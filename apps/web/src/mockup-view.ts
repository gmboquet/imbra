import { element, label } from "./panel-frame.js";
import { context2d, fitCanvas, themeColour } from "./panel-render.js";
import {
  boxFromDrag,
  describeMockup,
  grabAt,
  isDrawn,
  moveBox,
  normaliseBox,
  nudge,
  resizeBox,
  SPACE,
  toCanvas,
  toCanvasY,
  toSpace,
  viewportFor,
  type Viewport,
} from "./mockup-canvas.js";
import { projectID, type BoxKind, type MockupBox } from "./project-store.js";
import { t } from "./i18n.js";

export { describeMockup };

/**
 * The sketch, on screen.
 *
 * Canvas for the boxes and a DOM overlay for the handles — the same division the waveform panel uses,
 * and for the same reason: pixels where there are many of them, elements where somebody has to click,
 * focus or read a label. It also means the whole thing is reachable by keyboard without inventing a
 * focus model for a canvas, which is what makes this a section of the specification everybody can
 * write rather than only people with a mouse.
 */

export interface SketchOptions {
  kinds: readonly BoxKind[];
  onChange(boxes: MockupBox[]): void;
  /** Called before a removal, so the panel can offer an undo for it. */
  onRemoved(): void;
  /** The one-line description, so the panel's note follows the sketch without repainting it. */
  onDescribed?(line: string): void;
  ask(question: string, initial?: string): string | null | Promise<string | null>;
}

export function mountSketch(
  stage: HTMLElement,
  initial: readonly MockupBox[],
  options: SketchOptions,
): void {
  let boxes = [...initial];
  let selected: string | null = null;
  const labelBox = (box: MockupBox): void => {
    const apply = (text: string | null): void => {
      if (text === null || !boxes.some((held) => held.boxID === box.boxID)) return;
      commit(boxes.map((held) => held.boxID === box.boxID ? { ...held, label: text } : held));
    };
    const answer = options.ask("Label this region", box.label);
    if (answer instanceof Promise) void answer.then(apply);
    else apply(answer);
  };

  const frame = element("div", "wb-sketch");
  const canvas = document.createElement("canvas");
  canvas.className = "wb-canvas";
  const overlay = element("div", "wb-sketch-overlay");
  const controls = element("div", "wb-sketch-controls");
  frame.append(canvas, overlay);
  stage.append(frame, controls);

  const size = (): { width: number; height: number } => ({
    width: typeof frame.clientWidth === "number" && frame.clientWidth > 0 ? frame.clientWidth : 420,
    height: typeof frame.clientHeight === "number" && frame.clientHeight > 0 ? frame.clientHeight : 320,
  });

  const commit = (next: MockupBox[]): void => {
    boxes = next;
    options.onChange(boxes);
    options.onDescribed?.(describeMockup(boxes));
    draw();
  };

  const view = (): Viewport => {
    const { width, height } = size();
    return viewportFor(width, height);
  };

  const draw = (): void => {
    const { width, height } = size();
    const fitted = fitCanvas(canvas, width, height);
    const ctx = context2d(canvas);
    const port = viewportFor(width, height);
    if (ctx && fitted) {
      // The logical square, so it is obvious the sketch is a fixed frame rather than the panel's shape.
      ctx.fillStyle = themeColour(frame, "--surface-2", "#f1f3f1");
      ctx.fillRect(port.x, port.y, port.size, port.size);
      ctx.strokeStyle = themeColour(frame, "--border", "#e2e6e3");
      ctx.lineWidth = 1;
      ctx.strokeRect(port.x + 0.5, port.y + 0.5, port.size - 1, port.size - 1);

      for (const box of boxes) {
        const x = toCanvas(port, box.x);
        const y = toCanvasY(port, box.y);
        const w = (box.w / SPACE) * port.size;
        const h = (box.h / SPACE) * port.size;
        const chosen = box.boxID === selected;
        ctx.fillStyle = themeColour(frame, "--surface", "#ffffff");
        ctx.fillRect(x, y, w, h);
        ctx.strokeStyle = chosen
          ? themeColour(frame, "--accent", "#0d7a5a")
          : themeColour(frame, "--border-strong", "#cdd4d0");
        ctx.lineWidth = chosen ? 2 : 1;
        ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
        if (chosen) {
          // The resize handle, drawn only on the selected box: eight of them at once is a sketch you
          // cannot see for its own controls.
          ctx.fillStyle = themeColour(frame, "--accent", "#0d7a5a");
          ctx.fillRect(x + w - 9, y + h - 9, 8, 8);
        }
      }
    }
    paintOverlay(port);
    paintControls();
  };

  /** Labels and hit targets as elements, so they are focusable, readable and announced. */
  const paintOverlay = (port: Viewport): void => {
    overlay.replaceChildren();
    for (const box of boxes) {
      const node = element("button", `wb-sketch-box${box.boxID === selected ? " is-selected" : ""}`);
      (node as HTMLButtonElement).type = "button";
      node.style.left = `${toCanvas(port, box.x)}px`;
      node.style.top = `${toCanvasY(port, box.y)}px`;
      node.style.width = `${(box.w / SPACE) * port.size}px`;
      node.style.height = `${(box.h / SPACE) * port.size}px`;
      node.dataset["boxId"] = box.boxID;
      node.setAttribute(
        "aria-label",
        t("project.arrowsMoveShiftAndArrows", { value: box.label || t("project.unlabelledRegion"), kind: box.kind }),
      );
      const caption = element("span", "wb-sketch-label", box.label || t("project.unlabelled"));
      node.append(caption);
      if (box.kind !== "none") node.append(element("span", "wb-sketch-kind", box.kind));

      node.addEventListener("click", (event) => {
        event.stopPropagation();
        selected = box.boxID;
        draw();
      });
      node.addEventListener("dblclick", (event) => {
        event.stopPropagation();
        labelBox(box);
      });
      node.addEventListener("focus", () => {
        selected = box.boxID;
      });
      node.addEventListener("keydown", (event) => {
        const key = event as KeyboardEvent;
        if (key.key === "Delete" || key.key === "Backspace") {
          key.preventDefault();
          options.onRemoved();
          selected = null;
          commit(boxes.filter((b) => b.boxID !== box.boxID));
          return;
        }
        const moved = nudge(box, key.key, key.shiftKey);
        if (moved === null) return;
        key.preventDefault();
        commit(boxes.map((b) => (b.boxID === box.boxID ? moved : b)));
      });
      overlay.append(node);
    }
  };

  const paintControls = (): void => {
    controls.replaceChildren();
    const box = boxes.find((b) => b.boxID === selected);
    if (!box) {
      controls.append(label("nothing selected — drag on the frame to draw a region"));
      return;
    }
    controls.append(label("selected"));
    const kind = document.createElement("select");
    kind.className = "wb-select";
    kind.setAttribute("aria-label", t("project.whatKindOfThingGoes"));
    for (const option of options.kinds) {
      const node = document.createElement("option");
      node.value = option;
      node.textContent = option;
      if (option === box.kind) node.selected = true;
      kind.append(node);
    }
    kind.addEventListener("change", () =>
      commit(boxes.map((b) => (b.boxID === box.boxID ? { ...b, kind: kind.value as BoxKind } : b))),
    );
    controls.append(kind);

    const rename = element("button", "wb-link", t("project.label"));
    (rename as HTMLButtonElement).type = "button";
    rename.addEventListener("click", () => {
      labelBox(box);
    });
    const remove = element("button", "wb-link", t("project.remove"));
    (remove as HTMLButtonElement).type = "button";
    remove.addEventListener("click", () => {
      options.onRemoved();
      selected = null;
      commit(boxes.filter((b) => b.boxID !== box.boxID));
    });
    controls.append(rename, remove);
  };

  /* ------------------------------------------------------------------------------ the pointer */

  let action:
    | { kind: "draw"; from: { x: number; y: number } }
    | { kind: "move" | "resize"; boxID: string; last: { x: number; y: number } }
    | null = null;

  const pointIn = (event: PointerEvent): { x: number; y: number } =>
    toSpace(view(), event.offsetX, event.offsetY);

  frame.addEventListener("pointerdown", (event) => {
    const pointer = event as PointerEvent;
    const at = pointIn(pointer);
    const grabbed = grabAt(boxes, at);
    if (grabbed && grabbed.grab !== null) {
      selected = grabbed.box.boxID;
      action = { kind: grabbed.grab, boxID: grabbed.box.boxID, last: at };
    } else {
      selected = null;
      action = { kind: "draw", from: at };
    }
    try {
      // Refuses for a pointer the element never saw — which costs the capture and must not cost the
      // gesture, because a throw here aborts the handler before the box is even started.
      frame.setPointerCapture?.(pointer.pointerId);
    } catch {
      /* Drawing still works; only the capture is lost. */
    }
    draw();
  });

  frame.addEventListener("pointermove", (event) => {
    if (action === null) return;
    const at = pointIn(event as PointerEvent);
    if (action.kind === "draw") return;
    const dx = at.x - action.last.x;
    const dy = at.y - action.last.y;
    action.last = at;
    const held = action;
    commit(
      boxes.map((b) =>
        b.boxID === held.boxID
          ? held.kind === "move"
            ? moveBox(b, dx, dy)
            : resizeBox(b, dx, dy)
          : b,
      ),
    );
  });

  const finish = (event: Event): void => {
    if (action === null) return;
    const held = action;
    action = null;
    if (held.kind !== "draw") return;
    const at = pointIn(event as PointerEvent);
    // A short drag is a click that missed, not a region nobody can see or grab.
    if (!isDrawn(held.from, at)) {
      draw();
      return;
    }
    const box = boxFromDrag(held.from, at, projectID("box"));
    selected = box.boxID;
    commit([...boxes, normaliseBox(box)]);
  };
  frame.addEventListener("pointerup", finish);
  frame.addEventListener("pointercancel", finish);

  draw();
}
