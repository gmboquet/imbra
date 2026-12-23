import {
  activateTab,
  clampRatio,
  closePanel,
  deserialiseLayout,
  dropOnRoot,
  dropPanel,
  findPanel,
  panel as makePanel,
  panels as allPanels,
  preset,
  PRESETS,
  serialiseLayout,
  setRatio,
  split,
  splitTabset,
  tabset,
  tabsets,
  zoneOf,
  type DockNode,
  type DropZone,
  type PanelInstance,
  type PanelType,
  type Rect,
  revealPanel,
} from "./dock.js";
import {
  compactState,
  element,
  errorState,
  shouldDim,
  type PanelContext,
  type PanelDefinition,
  type PanelHandle,
} from "./panel-frame.js";
import type { SelectionBus } from "./selection.js";
import { holdsShortcutKey, isMacPlatform } from "./shortcut-keys.js";
import { format, t } from "./i18n.js";
import type { ResearchRun } from "./research-run.js";

/**
 * The dock, on screen.
 *
 * `dock.ts` decides what the arrangement is; this puts it in the DOM and lets somebody change it with
 * a pointer or a keyboard. The one invariant that shapes the whole file: **a panel is mounted once and
 * moved thereafter**. Splits, drags, tab changes and resizes reparent the panel's element; none of them
 * rebuilds it. A canvas that is re-created on every divider drag loses its contents sixty times a
 * second, and a table that is re-created loses the reader's scroll — which is the difference between a
 * layout you can arrange while reading and one you arrange first and read afterwards.
 */

interface Mounted {
  instance: PanelInstance;
  definition: PanelDefinition;
  frame: HTMLElement;
  body: HTMLElement;
  handle: PanelHandle;
  /** Set when a call into the panel threw; it is not called into again. */
  failed?: boolean;
  subtitle: HTMLElement;
  /** Shown in place of the body when the pane is below the panel's declared minimum. */
  compact: HTMLElement;
}

export interface DockOptions {
  /** Scoped per problem, so two runs do not share an arrangement built for one of them. */
  storageKey: string;
  bus: SelectionBus;
  run: ResearchRun | null;
  /** Extra parameters every panel is built with, such as the program nodes for the chain view. */
  sharedParams?: Record<string, unknown>;
  /** Somewhere to announce what a keyboard command just did. */
  announce?(message: string): void;
  /**
   * Which arrangement a workspace opens on when nothing is stored.
   *
   * The first preset was used unconditionally, and it is the one that reads a finished run — so a
   * workspace where nothing has run yet opened on four panels each saying "this run published
   * nothing", with the one panel that has anything to do before a run hidden behind a button nobody
   * had a reason to press. An empty workspace should open on the thing there is to do in it.
   */
  defaultPreset?: string;
}

const NAMED_SUFFIX = ":layouts";

export class Dock {
  private tree: DockNode;
  private readonly mounted = new Map<string, Mounted>();
  private readonly registry: Map<PanelType, PanelDefinition>;
  private readonly root: HTMLElement;
  private readonly options: DockOptions;
  private readonly overlay: HTMLElement;
  private focused: string | null = null;
  /** Temporary and outside the tree: `⌘⇧F` must not rearrange anything it cannot put back. */
  private maximised: string | null = null;
  private dragging: PanelInstance | null = null;
  private observer: ResizeObserver | null = null;
  /*
   * A second observer, because a subtitle is a caption and a caption goes stale when the thing it
   * captions changes.
   *
   * `subtitle()` is a getter the dock had to know to call, and it called it on mount, on a selection
   * and on a parameter change — never when the panel's own request came back. Every panel that reads
   * a gateway sets its subtitle in a `.then`, so the title bar kept whatever the panel said before it
   * had an answer. Found in the running application: "Made again" listed 14,754 derivations under a
   * title bar reading "nothing recorded", which is this workspace's phrase for looked-and-found-none.
   *
   * Deriving it from the body instead of waiting to be told is what makes it hold for panels nobody
   * has written yet. The alternative — a `changed()` the panel calls — is one more thing to forget at
   * one of forty sites, and the site that forgets is the one nobody notices.
   */
  private bodyWatcher: MutationObserver | null = null;
  private watched = new Set<HTMLElement>();
  private subtitlePass = false;

  constructor(root: HTMLElement, definitions: readonly PanelDefinition[], options: DockOptions) {
    this.root = root;
    this.options = options;
    this.registry = new Map(definitions.map((definition) => [definition.type, definition]));
    this.overlay = element("div", "wb-dropzone");
    this.overlay.hidden = true;
    this.tree =
      deserialiseLayout(readStored(options.storageKey), new Set(this.registry.keys())) ??
      preset(options.defaultPreset ?? PRESETS[0]!.id);
    this.root.classList.add("wb-dock");
    this.root.append(this.overlay);
    this.bindKeyboard();
    this.bindSelection();
    this.render();
  }

  /* ------------------------------------------------------------------------------- rendering */

  /** Replace a run only after the reader applies its pending records; keep the arrangement. */
  updateRun(run: ResearchRun | null): void {
    this.options.run = run;
    for (const held of this.mounted.values()) {
      this.releaseMounted(held);
    }
    this.mounted.clear();
    this.render();
    this.resizeAll();
  }

  render(): void {
    /*
     * Was the reader's focus in here? Checked before the tree is replaced, because replacing it destroys
     * the element that held it.
     *
     * Every render rebuilds the whole dock, so a tab click, a close or ⌃⇧F left focus on the page body.
     * Only `focus()` put it back, by hand, afterwards; every other path forgot. And with focus on the
     * body the dock's own key handler never saw the next key — pressing ⌃⇧F a second time to restore a
     * maximised panel did nothing. Restoring here makes every path keep it.
     */
    const hadFocus = typeof document !== "undefined" && document.activeElement !== null &&
      typeof this.root.contains === "function" && this.root.contains(document.activeElement);
    const structure = element("div", "wb-dock-tree");
    const wanted = new Set(allPanels(this.tree).map((instance) => instance.instanceID));
    for (const [instanceID, held] of this.mounted) {
      if (wanted.has(instanceID)) continue;
      this.releaseMounted(held);
      this.mounted.delete(instanceID);
    }
    if (this.maximised !== null && wanted.has(this.maximised)) {
      const held = this.mount(findPanel(this.tree, this.maximised)!.panel);
      structure.append(wrapMaximised(held.frame, held.definition.name, () => this.toggleMaximise()));
    } else {
      structure.append(this.renderNode(this.tree));
    }
    // The overlay is kept across renders so a drop highlight survives the re-layout a drag causes.
    this.root.replaceChildren(structure, this.overlay);
    if (hadFocus) this.restoreFocus();
    this.pruneWatched();
    this.refreshSubtitles();
    this.applyDimming();
  }

  private renderNode(node: DockNode): HTMLElement {
    if (node.kind === "tabset") return this.renderTabset(node);
    const box = element("div", "wb-split");
    box.dataset["orientation"] = node.orientation;
    const a = element("div", "wb-pane");
    const b = element("div", "wb-pane");
    a.style.flex = `${node.ratio} 1 0`;
    b.style.flex = `${1 - node.ratio} 1 0`;
    a.append(this.renderNode(node.a));
    b.append(this.renderNode(node.b));
    box.append(a, this.divider(node.splitID, node.orientation, box, node.ratio), b);
    return box;
  }

  /**
   * A divider whose visible line is one pixel and whose hit area is four.
   *
   * The gap between panels *is* the divider, so a workspace of six panels spends six pixels on
   * furniture rather than eighty. A one-pixel grab target would be unusable, hence the two separate
   * numbers.
   */
  private divider(splitID: string, orientation: "row" | "column", box: HTMLElement, ratio: number): HTMLElement {
    const handle = element("div", "wb-divider");
    handle.dataset["orientation"] = orientation;
    handle.setAttribute("role", "separator");
    /*
     * Named and valued, as the app's other three separators are.
     *
     * A focusable separator with no name and no value is announced as "separator" and nothing else, so a
     * screen-reader user could reach it and move it and never learn what it divided or where it stood.
     */
    handle.setAttribute("aria-label", orientation === "row" ? t("app.resizeThePanesLeftAnd") : t("app.resizeThePanesAboveAnd"));
    handle.setAttribute("aria-valuemin", "0");
    handle.setAttribute("aria-valuemax", "100");
    handle.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
    handle.setAttribute("aria-orientation", orientation === "row" ? "vertical" : "horizontal");
    handle.tabIndex = 0;

    const drag = (event: PointerEvent): void => {
      const rect = rectOf(box);
      if (!rect) return;
      const along = orientation === "row" ? rect.width : rect.height;
      const from = orientation === "row" ? rect.x : rect.y;
      const at = orientation === "row" ? event.clientX : event.clientY;
      // Clamped against the container's real pixel size, so neither side can be dragged below the
      // 120 pixels that make a panel readable.
      this.tree = setRatio(this.tree, splitID, clampRatio((at - from) / Math.max(1, along), along));
      this.applyRatios();
    };

    handle.addEventListener("pointerdown", (event) => {
      const pointer = event as PointerEvent;
      handle.setPointerCapture?.(pointer.pointerId);
      handle.classList.add("is-dragging");
      const move = (moved: Event): void => drag(moved as PointerEvent);
      const up = (): void => {
        handle.removeEventListener("pointermove", move);
        handle.classList.remove("is-dragging");
        // Written once, at the end. Persisting on every frame of a drag writes to storage sixty times
        // a second to record positions nobody stopped at.
        this.persist();
        this.resizeAll();
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up, { once: true });
      handle.addEventListener("pointercancel", up, { once: true });
    });

    handle.addEventListener("dblclick", () => {
      this.tree = setRatio(this.tree, splitID, 0.5);
      this.applyRatios();
      this.persist();
      this.resizeAll();
    });

    handle.addEventListener("keydown", (event) => {
      const key = (event as KeyboardEvent).key;
      const step = key === "ArrowLeft" || key === "ArrowUp" ? -0.02 : key === "ArrowRight" || key === "ArrowDown" ? 0.02 : 0;
      if (step === 0) return;
      event.preventDefault();
      const current = splitRatio(this.tree, splitID);
      this.tree = setRatio(this.tree, splitID, current + step);
      this.applyRatios();
      this.persist();
      this.resizeAll();
    });

    return handle;
  }

  /**
   * Adjust the flex bases in place rather than re-rendering.
   *
   * This is what makes a divider drag cost nothing: the panels never move in the DOM, so no canvas is
   * recreated and no scroll position is lost — only two numbers change.
   */
  private applyRatios(): void {
    const boxes = [...this.root.querySelectorAll<HTMLElement>(".wb-split")];
    const found = splitList(this.tree);
    for (const [index, box] of boxes.entries()) {
      const node = found[index];
      if (!node) continue;
      const [a, , b] = [...box.children] as HTMLElement[];
      if (a) a.style.flex = `${node.ratio} 1 0`;
      if (b) b.style.flex = `${1 - node.ratio} 1 0`;
    }
  }

  private renderTabset(node: ReturnType<typeof tabset>): HTMLElement {
    const box = element("div", "wb-tabset");
    box.dataset["tabsetId"] = node.tabsetID;
    /*
     * One 22-pixel strip, doing both jobs.
     *
     * A tab strip above a panel title bar is 44 pixels of chrome over a body that may be 120 pixels
     * tall. So the tabs *are* the title bar: a tab per panel on the left, the active panel's
     * parameters and its overflow menu on the right.
     */
    const strip = element("div", "wb-titlebar");
    // The container its tabs belong to, so a reader hears "tab 2 of 3".
    strip.setAttribute("role", "tablist");
    const active = node.panels[Math.max(0, Math.min(node.activeIndex, node.panels.length - 1))];
    for (const [index, instance] of node.panels.entries()) {
      strip.append(this.tabButton(node.tabsetID, instance, index === node.activeIndex));
    }
    const held = active ? this.mount(active) : null;
    const spacer = element("div", "wb-titlebar-spacer");
    strip.append(spacer);
    if (held) {
      strip.append(held.subtitle);
      strip.append(this.overflowMenu(held));
    }
    box.append(strip);
    const bodyBox = element("div", "wb-tabset-body");
    if (held) bodyBox.append(held.frame);
    else bodyBox.append(this.emptyState());
    box.append(bodyBox);
    return box;
  }

  /**
   * What an empty pane says, and what it offers.
   *
   * "Drag a panel in" is right beside other panels and a dead end in a dock with none: closing the last
   * panel left that sentence and nothing anywhere to drag, with focus outside the dock. An empty dock
   * says where panels come from and offers the first layout, which is one press back to something.
   */
  private emptyState(): HTMLElement {
    const box = element("div", "wb-state wb-state-empty");
    if (allPanels(this.tree).length > 0) {
      box.textContent = t("app.nothingDockedHereDragA");
      return box;
    }
    const first = PRESETS[0];
    box.append(element("p", "", t("app.nothingIsDockedAddOne")));
    if (first) {
      const again = element("button", "wb-bar-button wb-empty-layout", t("app.useTheLayout", { name: first.name })) as HTMLButtonElement;
      again.type = "button";
      again.addEventListener("click", () => {
        this.usePreset(first.id);
        this.options.announce?.(`${first.name} layout applied.`);
      });
      box.append(again);
    }
    return box;
  }

  /**
   * The tab, which is also the drag handle and the focus target.
   *
   * A real `<button>` with `aria-grabbed`, because the pattern is announced to a screen reader and a
   * div with a pointer handler announces nothing. The keyboard equivalent of dragging lives on the same
   * element, so a person who cannot drag reaches the same arrangements from the same place.
   */
  private tabButton(tabsetID: string, instance: PanelInstance, isActive: boolean): HTMLElement {
    const definition = this.registry.get(instance.type);
    const button = element("button", "wb-tab-handle", definition?.name ?? instance.type);
    (button as HTMLButtonElement).type = "button";
    button.dataset["instanceId"] = instance.instanceID;
    // The type as well as the instance: a tab that is not the active one has no mounted panel, and
    // relabelling has to reach it too or half the tabs stay in the language the page started in.
    button.dataset["panelType"] = instance.type;
    button.setAttribute("aria-grabbed", "false");
    // `role="tab"`, or `aria-selected` is ignored and the active tab reads as a plain button.
    button.setAttribute("role", "tab");
    button.setAttribute("aria-selected", String(isActive));
    button.tabIndex = 0;
    if (isActive) button.classList.add("is-active");
    if (instance.instanceID === this.focused) button.classList.add("is-focused");

    button.addEventListener("click", () => {
      const found = findPanel(this.tree, instance.instanceID);
      if (!found) return;
      this.focused = instance.instanceID;
      this.tree = activateTab(this.tree, tabsetID, found.index);
      this.render();
      this.persist();
    });

    button.addEventListener("pointerdown", (event) => {
      const pointer = event as PointerEvent;
      if (pointer.button !== 0) return;
      let started = false;
      const move = (moved: Event): void => {
        const at = moved as PointerEvent;
        if (!started && Math.hypot(at.clientX - pointer.clientX, at.clientY - pointer.clientY) < 4) return;
        if (!started) {
          started = true;
          this.dragging = instance;
          button.setAttribute("aria-grabbed", "true");
          this.root.classList.add("is-dragging");
        }
        this.showDropTarget(at.clientX, at.clientY);
      };
      const up = (finished: Event): void => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        if (!started) return;
        const at = finished as PointerEvent;
        this.dropAt(at.clientX, at.clientY);
        button.setAttribute("aria-grabbed", "false");
        this.root.classList.remove("is-dragging");
        this.overlay.hidden = true;
        this.dragging = null;
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    });

    button.addEventListener("keydown", (event) => {
      const key = event as KeyboardEvent;
      if (!key.metaKey || !key.altKey) return;
      const zone = arrowZone(key.key);
      if (zone === null) return;
      key.preventDefault();
      this.moveToEdge(instance.instanceID, zone);
    });

    button.addEventListener("focus", () => {
      this.focused = instance.instanceID;
    });

    return button;
  }

  /** The overflow menu: close, split, and the panel's own actions if it grows any. */
  private overflowMenu(held: Mounted): HTMLElement {
    const box = document.createElement("details");
    box.className = "wb-overflow";
    const summary = document.createElement("summary");
    summary.setAttribute("aria-label", t("app.panelMenu", { name: held.definition.name }));
    summary.dataset["menuFor"] = held.instance.instanceID;
    summary.textContent = "⋯";
    box.append(summary);
    const menu = element("div", "wb-overflow-menu");
    const add = (text: string, run: () => void): void => {
      const item = element("button", "wb-overflow-item", text);
      (item as HTMLButtonElement).type = "button";
      item.addEventListener("click", () => {
        box.open = false;
        run();
      });
      menu.append(item);
    };
    // This panel, as Close already does. Split used whichever panel held focus, so Evidence ⋯ → Split
    // right put a copy of Project beside the tabset — and after a layout load, when focus named a panel
    // no longer in the tree, both items did nothing at all.
    add(t("app.splitRight"), () => this.splitFocused("row", held.instance.instanceID));
    add(t("app.splitDown"), () => this.splitFocused("column", held.instance.instanceID));
    add(t("app.close"), () => this.close(held.instance.instanceID));
    box.append(menu);
    return box;
  }

  /* ---------------------------------------------------------------------------------- mounting */

  private mount(instance: PanelInstance): Mounted {
    const held = this.mounted.get(instance.instanceID);
    if (held) return held;
    const definition = this.registry.get(instance.type);
    const frame = element("div", "wb-panel");
    const body = element("div", "wb-panel-body");
    const compact = element("div", "wb-panel-compact");
    frame.append(body, compact);
    const subtitle = element("span", "wb-subtitle");

    if (!definition) {
      // Cannot happen through `deserialiseLayout`, which drops unknown types. Reached only if a preset
      // names a panel the registry does not have, and saying so beats an empty frame.
      body.append(element("div", "wb-state wb-state-error", t("app.noRendererForPanelType", { type: instance.type })));
      const stub: Mounted = {
        compact,
        instance,
        definition: {
          type: instance.type,
          name: instance.type,
          minWidth: 0,
          minHeight: 0,
          expresses: [],
          mount: () => ({ subtitle: () => "" }),
        },
        frame,
        body,
        handle: { subtitle: () => "unavailable" },
        subtitle,
      };
      this.mounted.set(instance.instanceID, stub);
      return stub;
    }

    /*
     * Read when asked, not copied at mount.
     *
     * `params` was a snapshot taken once, while `setParams` wrote `instance.params` — so a panel that
     * set two parameters in turn lost the first. The obvious idiom is
     * `setParams({ ...context.params, source: id })`, and the second call handed back the *mount-time*
     * bag with the first change missing from it.
     *
     * Found in `panel-decision-setup`: choose a case, then accept an assumption, and the `caseID` the
     * picker wrote was dropped by the edit. A getter costs an object per read and removes the whole
     * class, rather than asking every panel to remember to re-read.
     */
    const shared = (): Record<string, unknown> => this.options.sharedParams ?? {};
    const context: PanelContext = {
      instanceID: instance.instanceID,
      get params() {
        return { ...shared(), ...instance.params };
      },
      run: this.options.run,
      bus: this.options.bus,
      setParams: (next) => {
        /*
         * Only the panel's own parameters are stored.
         *
         * A panel reads one bag — its own settings merged over the workspace's shared ones — and the
         * obvious way to change a setting is `setParams({...params, source: id})`, which hands the
         * merged bag straight back. Storing that merged bag would fold the whole project view and
         * every program node into this panel's parameters, and then into the serialised layout in
         * local storage: a few kilobytes of arrangement becomes a copy of the run, written again on
         * every click, until the quota refuses it and the layout silently stops being saved at all.
         */
        instance.params = Object.fromEntries(
          Object.entries(next).filter(([key]) => !(key in (this.options.sharedParams ?? {}))),
        );
        this.persist();
        /*
         * After the caller has finished, not during it.
         *
         * A panel that changes its own parameter almost always rebuilds itself immediately afterwards
         * — a different data source, a different tab — and reading the subtitle synchronously here
         * reads the *old* body's answer. Found in the running application: switching a data panel from
         * the waveform to an elevation grid drew the grid and left the title bar still saying
         * "4 traces · decimated 1:124", which is a caption describing something else on screen.
         *
         * A microtask rather than an ordering rule each panel has to remember, because the panel that
         * forgets it is the one nobody notices.
         */
        queueMicrotask(() => this.refreshSubtitles());
      },
      reveal: (type, params) => this.revealType(type, params),
    };
    /*
     * One panel that throws must not take the workbench with it.
     *
     * `render()` builds the whole tree and only then calls `replaceChildren`, so a throw from any
     * panel's `mount` escaped before anything was attached and the reader got an empty window rather
     * than one panel saying something went wrong. Demonstrated with a 240-trace seismic section:
     * `Math.max(...samples)` exceeded the argument limit, and the whole dock went blank.
     *
     * The panel that failed says so, names its type, and the rest of the arrangement is untouched.
     * The message is the error's own, because "something went wrong" is not something anyone can act
     * on and this is the one place that knows which panel it was.
     */
    let handle: PanelHandle;
    try {
      handle = definition.mount(body, context);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      body.replaceChildren(errorState(t("app.thePanelCouldNotBe", { name: definition.name }), why));
      handle = { subtitle: () => "could not be drawn" };
    }
    const record: Mounted = { instance, definition, frame, body, handle, subtitle, compact };
    this.mounted.set(instance.instanceID, record);
    this.observe(record);
    this.watchBody(record);
    /*
     * A panel opened while something is selected is told what is selected.
     *
     * `react` was reached only from the bus subscription, which fires on publish — so a panel mounted
     * afterwards never heard about the standing selection. That is the ordinary order of events, not
     * an edge: brush a region on the map, then open the panel that answers questions about a region,
     * and it showed the whole workspace while the title bar said a region was selected. Worse, the
     * frame was dimmed by `applyDimming`, so the one panel that could have answered looked like the
     * one panel that had nothing to say.
     *
     * Deferred, and then three things the first version of this got wrong.
     *
     * It is checked against `this.mounted` rather than trusting the captured handle: `render` can run
     * again in the same task — `usePreset`, `loadLayout` and `updateRun` all destroy every mounted
     * panel synchronously — and reacting on a destroyed handle had `panel-support` issuing a live
     * request and painting into removed DOM.
     *
     * The subtitle is refreshed afterwards, which `bindSelection` does and this did not. `render`
     * calls `refreshSubtitles` synchronously before this runs, so a panel whose `react` sets its
     * subtitle — both of the ones that react to a region do — kept the title bar reading "nothing
     * asked" over a body that had answered. That is the mirror image of the bug above.
     *
     * And a timeout rather than a microtask: a microtask runs in the same task, before layout, so the
     * react implementations that call `scrollIntoView` force the very reflow the deferral was meant
     * to let the mount finish first.
     */
    if (this.options.bus.selection !== null) {
      const id = instance.instanceID;
      setTimeout(() => {
        const live = this.mounted.get(id);
        if (live === undefined || live.handle !== handle) return;
        /*
         * Re-read, not the value captured at mount.
         *
         * A publish between the mount and this callback is delivered synchronously by the bus
         * subscription; delivering the snapshot afterwards would put the older selection on top of
         * the newer one, and then refresh the subtitle to match the wrong one.
         */
        const now = this.options.bus.selection;
        if (now === null) return;
        // Guarded like every other call in: this one ran from a timer, so a throw escaped as an
        // uncaught error and the panel was never marked as having stopped.
        this.guarded(live, () => handle.react?.(now, "mount"), undefined);
        this.refreshSubtitles();
      }, 0);
    }
    return record;
  }

  /**
   * Watch each panel's own box, so a resize reaches the renderer that needs it.
   *
   * One observer for the whole dock rather than one each, and it fires `resize` on the handle — never
   * a re-mount. Below the panel's declared minimum the body is marked compact and the panel renders
   * its summary instead of a crushed layout.
   *
   * **The frame is observed, not the body.** Going compact sets `display: none` on the body, whose
   * observed box is then zero by definition — so the next measurement is always below the minimum and
   * the panel can never come back. Found in the running application: a panel dragged narrow stayed
   * compact at every width thereafter, including full screen. The frame keeps its size whichever
   * state the panel is in, which is what makes the state recoverable.
   */
  private observe(record: Mounted): void {
    if (typeof ResizeObserver !== "function") return;
    if (this.observer === null) {
      this.observer = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const target = entry.target as HTMLElement;
          const held = [...this.mounted.values()].find((item) => item.frame === target);
          if (!held) continue;
          const { width, height } = entry.contentRect;
          const tooSmall = width < held.definition.minWidth || height < held.definition.minHeight;
          held.frame.classList.toggle("is-compact", tooSmall);
          if (tooSmall) {
            held.compact.replaceChildren(
              compactState(this.guarded(held, () => held.handle.compact?.() ?? held.handle.subtitle(), t("app.stoppedWorking"))),
            );
          } else {
            this.guarded(held, () => held.handle.resize?.(width, height), undefined);
          }
        }
      });
    }
    this.observer.observe(record.frame);
  }

  private resizeAll(): void {
    for (const held of this.mounted.values()) {
      const width = held.body.clientWidth ?? 0;
      const height = held.body.clientHeight ?? 0;
      this.guarded(held, () => held.handle.resize?.(width, height), undefined);
    }
  }

  /**
   * Re-read a panel's subtitle whenever its body changes.
   *
   * The body is watched, not the frame: the subtitle lives in the title bar, so writing it cannot
   * feed back into what is observed. `subtitlePass` collapses a burst of appends into one pass, which
   * matters because a panel renders a list one child at a time.
   */
  private watchBody(record: Mounted): void {
    if (typeof MutationObserver !== "function") return;
    if (this.bodyWatcher === null) {
      this.bodyWatcher = new MutationObserver(() => {
        if (this.subtitlePass) return;
        this.subtitlePass = true;
        queueMicrotask(() => {
          this.subtitlePass = false;
          this.refreshSubtitles();
        });
      });
    }
    this.bodyWatcher.observe(record.body, { childList: true, subtree: true, characterData: true });
    this.watched.add(record.body);
  }

  /**
   * Stop watching bodies whose panel is gone.
   *
   * `MutationObserver` has no `unobserve`, so the whole set is rebuilt when any member has left —
   * the same leak the `ResizeObserver` had, where a dock that had been rearranged three times held
   * every frame it had ever mounted.
   */
  private pruneWatched(): void {
    if (this.bodyWatcher === null) return;
    const live = new Set([...this.mounted.values()].map((held) => held.body));
    if ([...this.watched].every((body) => live.has(body))) return;
    this.bodyWatcher.disconnect();
    this.watched.clear();
    for (const held of this.mounted.values()) this.watchBody(held);
  }

  /**
   * Let go of a panel: destroy its handle and stop observing its frame.
   *
   * Written out five times, and two of the copies carried the same eight-line comment beginning
   * "Destroy *and* unobserve, as the other three teardown paths do" — which had become four, because
   * each copy of the comment was blind to the other being fixed. That is the shape the duplication
   * causes: a sixth teardown path gets the loop copied a sixth time and three comments still say
   * three. The pairing is an invariant `tools/panel_invariants.py` enforces, so it lives in one place.
   */
  private releaseMounted(held: Mounted): void {
    try {
      held.handle.destroy?.();
    } catch {
      // Released either way. A throw here stopped the release of every panel after it, so a layout
      // change left the old panels on screen beside the new ones.
    }
    this.observer?.unobserve(held.frame);
  }

  /**
   * Call into a panel without letting it take the dock down.
   *
   * `mount` was contained and nothing after it was. A `subtitle()` that throws made `new Dock()`
   * throw, because `render` refreshes every subtitle; a `react` that throws escaped `bus.publish` and
   * stopped every panel after it in the loop from hearing the selection; a `resize` that throws
   * escaped `add`. Each is the whole-window failure the mount guard exists to prevent, one call
   * later. A panel that throws once is marked, says so, and is not called into again.
   */
  private guarded<T>(held: Mounted, call: () => T, fallback: T): T {
    if (held.failed) return fallback;
    try {
      return call();
    } catch (error) {
      held.failed = true;
      const why = error instanceof Error ? error.message : String(error);
      held.body.replaceChildren(errorState(t("app.thePanelStoppedWorking", { name: held.definition.name }), why));
      held.subtitle.textContent = t("app.stoppedWorking");
      return fallback;
    }
  }

  private refreshSubtitles(): void {
    for (const held of this.mounted.values()) {
      held.subtitle.textContent = this.guarded(held, () => held.handle.subtitle(), t("app.stoppedWorking"));
    }
  }

  private bindSelection(): void {
    this.options.bus.subscribe((selection, origin) => {
      for (const held of this.mounted.values()) {
        held.frame.classList.toggle("is-dim", shouldDim(selection, held.definition));
        if (held.instance.instanceID === origin) continue;
        this.guarded(held, () => held.handle.react?.(selection, origin), undefined);
      }
      this.refreshSubtitles();
    });
  }

  private applyDimming(): void {
    const selection = this.options.bus.selection;
    for (const held of this.mounted.values()) {
      held.frame.classList.toggle("is-dim", shouldDim(selection, held.definition));
    }
  }

  /* ------------------------------------------------------------------------------- dragging */

  private tabsetRects(): Array<{ tabsetID: string; rect: Rect }> {
    return [...this.root.querySelectorAll<HTMLElement>(".wb-tabset")].flatMap((box) => {
      const rect = rectOf(box);
      const tabsetID = box.dataset["tabsetId"];
      return rect && tabsetID ? [{ tabsetID, rect }] : [];
    });
  }

  private targetAt(x: number, y: number): { tabsetID: string | null; zone: DropZone } | null {
    const home = this.dragging === null ? null : findPanel(this.tree, this.dragging.instanceID)?.tabsetID ?? null;
    for (const { tabsetID, rect } of this.tabsetRects()) {
      if (x < rect.x || y < rect.y || x > rect.x + rect.width || y > rect.y + rect.height) continue;
      /*
       * Over a tab strip is the centre, not an edge.
       *
       * The 22-pixel strip sits inside the top edge band, so dragging a tab 21 pixels along its own strip
       * read as a drop on the top edge and tore the panel out into a new split above. Moving along the
       * strip is reordering; nobody tears a panel off by sliding it within the row it is already in.
       *
       * Any strip, not only the panel's own: dropping a tab among another tabset's tabs is putting it
       * there as a tab, and that split the other tabset in two above it instead.
       */
      {
        const strip = this.root.querySelector<HTMLElement>(`.wb-tabset[data-tabset-id="${cssEscape(tabsetID)}"] .wb-titlebar`);
        const bar = strip ? rectOf(strip) : null;
        if (bar && y >= bar.y && y <= bar.y + bar.height) return { tabsetID, zone: "center" };
      }
      return { tabsetID, zone: zoneOf(rect, x, y) };
    }
    const outer = rectOf(this.root);
    if (!outer) return null;
    if (x < outer.x || y < outer.y || x > outer.x + outer.width || y > outer.y + outer.height) return null;
    // Over the workspace but not over any tabset: the outer edge, which splits the root.
    return { tabsetID: null, zone: zoneOf(outer, x, y) };
  }

  private showDropTarget(x: number, y: number): void {
    const target = this.targetAt(x, y);
    const outer = rectOf(this.root);
    if (!target || !outer) {
      this.overlay.hidden = true;
      return;
    }
    const rect =
      target.tabsetID === null
        ? outer
        : (this.tabsetRects().find((item) => item.tabsetID === target.tabsetID)?.rect ?? outer);
    const box = zoneRect(rect, target.zone);
    this.overlay.hidden = false;
    this.overlay.style.left = `${box.x - outer.x}px`;
    this.overlay.style.top = `${box.y - outer.y}px`;
    this.overlay.style.width = `${box.width}px`;
    this.overlay.style.height = `${box.height}px`;
    this.overlay.dataset["zone"] = target.zone;
  }

  private dropAt(x: number, y: number): void {
    const moving = this.dragging;
    const target = this.targetAt(x, y);
    if (!moving || !target) return;
    this.tree =
      target.tabsetID === null
        ? dropOnRoot(this.tree, moving, target.zone)
        : dropPanel(this.tree, moving, target.tabsetID, target.zone);
    this.render();
    this.persist();
    this.resizeAll();
  }

  /** The keyboard's version of a drag: move this panel to an edge of the workspace. */
  moveToEdge(instanceID: string, zone: DropZone): void {
    const found = findPanel(this.tree, instanceID);
    if (!found) return;
    const name = this.registry.get(found.panel.type)?.name ?? found.panel.type;
    // The only panel there is has no edge to move to: splitting around it left an empty pane reading
    // "Nothing docked here. Drag a panel in." with nothing anywhere to drag.
    if (allPanels(this.tree).length === 1) {
      this.options.announce?.(`${name} is the only panel, so there is no edge to move it to.`);
      return;
    }
    this.tree = dropOnRoot(this.tree, found.panel, zone);
    this.render();
    this.persist();
    this.resizeAll();
    // The panel's name, not its internal type.
    this.options.announce?.(`${name} moved to the ${zone} of the workspace.`);
  }

  /* ------------------------------------------------------------------------------- commands */

  private bindKeyboard(): void {
    const mac = isMacPlatform();
    this.root.addEventListener("keydown", (event) => {
      const key = event as KeyboardEvent;
      // Command on a Mac and Control elsewhere, the rule the workspace keeps; see `shortcut-keys.ts`.
      if (!holdsShortcutKey(key, mac)) return;
      const instances = allPanels(this.tree);
      if (/^[1-9]$/.test(key.key)) {
        const target = instances[Number(key.key) - 1];
        if (!target) return;
        key.preventDefault();
        this.focus(target.instanceID);
        return;
      }
      if (key.key === "\\") {
        key.preventDefault();
        if (instances.length === 0) {
          this.options.announce?.("There is no panel to split.");
          return;
        }
        this.splitFocused("row");
        return;
      }
      if (key.key.toLowerCase() === "w") {
        key.preventDefault();
        // The focused panel, or the one a stale focus should have been; a keystroke that does nothing
        // and says nothing reads as a keyboard that is not listening.
        const target = this.focused !== null && findPanel(this.tree, this.focused) !== null ? this.focused : instances[0]?.instanceID;
        if (target === undefined) {
          this.options.announce?.("There is no panel to close.");
          return;
        }
        this.close(target);
        return;
      }
      if (key.shiftKey && key.key.toLowerCase() === "f") {
        key.preventDefault();
        this.toggleMaximise();
      }
    });
  }

  focus(instanceID: string): void {
    this.focused = instanceID;
    // `revealPanel` rather than the same three lines again: it existed in `dock.ts`, was written out
    // here, and so had no callers while its own comment said a link brings a panel forward this way.
    this.tree = revealPanel(this.tree, instanceID);
    this.render();
    const button = this.root.querySelector<HTMLElement>(`[data-instance-id="${cssEscape(instanceID)}"]`);
    button?.focus?.();
  }

  /**
   * Split the focused panel, putting a copy of the same type beside it.
   *
   * A copy rather than a chooser: the command exists to compare two of something — two rasters, the
   * plan beside the answer — and dropping a picker in the way of that is a dialogue between somebody
   * and the thing they were about to look at.
   */
  splitFocused(orientation: "row" | "column", target?: string): void {
    // A focus that names a panel no longer in the tree is no focus: fall back to the first one there
    // is rather than returning without doing anything the reader asked for.
    const focused = this.focused !== null && findPanel(this.tree, this.focused) !== null ? this.focused : null;
    const instanceID = target ?? focused ?? allPanels(this.tree)[0]?.instanceID;
    if (!instanceID) return;
    const found = findPanel(this.tree, instanceID);
    if (!found) return;
    const added = makePanel(found.panel.type, { ...found.panel.params });
    this.tree = splitTabset(this.tree, found.tabsetID, orientation, added);
    this.focused = added.instanceID;
    this.render();
    this.persist();
    this.resizeAll();
  }

  close(instanceID: string): void {
    const found = findPanel(this.tree, instanceID);
    const name = found ? this.registry.get(found.panel.type)?.name ?? found.panel.type : null;
    this.tree = closePanel(this.tree, instanceID);
    if (this.maximised === instanceID) this.maximised = null;
    if (this.focused === instanceID) this.focused = allPanels(this.tree)[0]?.instanceID ?? null;
    this.render();
    this.persist();
    this.resizeAll();
    if (name === null) return;
    if (allPanels(this.tree).length > 0) {
      this.options.announce?.(`${name} closed.`);
      return;
    }
    // The last one. Focus goes to the way back, rather than out of the dock to the top of the page.
    this.options.announce?.(`${name} closed. Nothing is docked now.`);
    this.root.querySelector<HTMLElement>(".wb-empty-layout")?.focus?.();
  }

  add(type: PanelType, params: Record<string, unknown> = {}): void {
    const instance = makePanel(type, params);
    const first = tabsets(this.tree)[0];
    this.tree = first
      ? dropPanel(this.tree, instance, first.tabsetID, "center")
      : split("row", tabset([instance]), tabset([]));
    this.focused = instance.instanceID;
    // Out of maximise, or the panel just added is somewhere nobody can see: "Map panel added" was
    // announced over a screen that did not change.
    this.maximised = null;
    this.render();
    this.persist();
    this.resizeAll();
  }

  /**
   * Bring a panel of this type forward, or open one. Used by a link that crosses panels.
   *
   * `maximise`: this panel alone, not whatever tabset it landed in beside. A link that reveals a
   * project is not a link to "the dock" — the dock might hold anything else somebody had open there,
   * evidence, a store, a map — and the project sharing a tab strip with all of it is exactly the kind
   * of unrelated neighbour the caller of this link never asked to see.
   */
  revealType(type: PanelType, params: Record<string, unknown> = {}, options: { maximise?: boolean } = {}): void {
    const existing = allPanels(this.tree).find((instance) => instance.type === type);
    if (!existing) {
      this.add(type, params);
    } else {
      const merged = { ...existing.params, ...params };
      const changed = JSON.stringify(merged) !== JSON.stringify(existing.params);
      existing.params = merged;
      /*
       * Remounted, not just refocused, when the params actually moved.
       *
       * `mount()` caches by instanceID and hands back the cached frame for a panel already mounted,
       * without calling the panel's own `mount(body, context)` again — so writing new params into
       * `existing.params` above changed what the dock remembers without changing what is on screen. A
       * project panel already open for one conversation kept showing that conversation after a link
       * meant to open a different one's plan: same panel type, same cached frame, an untouched body.
       * Skipped when nothing changed, so plainly refocusing an unchanged panel does not cost it its
       * scroll position or an edit in progress.
       */
      if (changed) {
        const held = this.mounted.get(existing.instanceID);
        if (held) {
          this.releaseMounted(held);
          this.mounted.delete(existing.instanceID);
        }
      }
      this.focus(existing.instanceID);
    }
    if (options.maximise && this.focused !== null) {
      this.maximised = this.focused;
      this.render();
      this.resizeAll();
    }
  }

  /**
   * Maximise, temporarily.
   *
   * Held outside the tree on purpose: the specification calls for a restore, and a maximise that
   * rewrote the arrangement could only restore it by remembering the old one anyway — with the added
   * risk of persisting the maximised state and leaving somebody with one panel and no way back.
   */
  /** Put focus back on the thing that should hold it after a render: the restore control, or the focused tab. */
  private restoreFocus(): void {
    const selector = this.maximised !== null
      ? ".wb-restore"
      : this.focused !== null ? `[data-instance-id="${cssEscape(this.focused)}"]` : ".wb-tab-handle";
    const target = this.root.querySelector<HTMLElement>(selector) ?? this.root.querySelector<HTMLElement>(".wb-tab-handle");
    target?.focus?.();
  }

  toggleMaximise(): void {
    const instanceID = this.focused ?? allPanels(this.tree)[0]?.instanceID ?? null;
    // Nothing to maximise said as that, not as "Panel restored." over a dock that did not change.
    if (this.maximised === null && instanceID === null) {
      this.options.announce?.("There is no panel to maximise.");
      return;
    }
    this.maximised = this.maximised === null ? instanceID : null;
    this.render();
    this.resizeAll();
    this.options.announce?.(this.maximised === null ? "Panel restored." : "Panel maximised.");
  }

  usePreset(id: string): void {
    for (const held of this.mounted.values()) this.releaseMounted(held);
    this.mounted.clear();
    this.tree = preset(id);
    this.focused = null;
    this.maximised = null;
    this.render();
    this.persist();
    this.resizeAll();
  }

  /* ----------------------------------------------------------------------------- persistence */

  private persist(): void {
    writeStored(this.options.storageKey, serialiseLayout(this.tree));
  }

  /** Named arrangements a reader saved, so a person can keep more than one way of looking. */
  savedLayouts(): string[] {
    const raw = readStored(this.options.storageKey + NAMED_SUFFIX);
    if (raw === null) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      return typeof parsed === "object" && parsed !== null ? Object.keys(parsed) : [];
    } catch {
      return [];
    }
  }

  saveLayout(name: string): void {
    const raw = readStored(this.options.storageKey + NAMED_SUFFIX);
    let held: Record<string, string> = {};
    try {
      const parsed: unknown = raw === null ? {} : JSON.parse(raw);
      if (typeof parsed === "object" && parsed !== null) held = parsed as Record<string, string>;
    } catch {
      held = {};
    }
    held[name] = serialiseLayout(this.tree);
    writeStored(this.options.storageKey + NAMED_SUFFIX, JSON.stringify(held));
  }

  loadLayout(name: string): boolean {
    const raw = readStored(this.options.storageKey + NAMED_SUFFIX);
    if (raw === null) return false;
    try {
      const parsed = JSON.parse(raw) as Record<string, string>;
      const stored = deserialiseLayout(parsed[name] ?? null, new Set(this.registry.keys()));
      if (!stored) return false;
      for (const held of this.mounted.values()) this.releaseMounted(held);
      this.mounted.clear();
      this.tree = stored;
      /*
       * Cleared, as a preset clears them. Both name panels in the arrangement being replaced: a
       * `focused` left over made the ⋯ menu's split do nothing, and a `maximised` left over kept the
       * reader in a view of a panel that is no longer anywhere in the layout.
       */
      this.focused = null;
      this.maximised = null;
      this.render();
      this.persist();
      this.resizeAll();
      return true;
    } catch {
      return false;
    }
  }

  get layout(): DockNode {
    return this.tree;
  }

  /**
   * Tear the dock down, telling every panel first.
   *
   * A panel may hold something that is not its own — the chat panel borrows the application's one live
   * messenger subtree — and emptying the root without saying so takes that with it. Found by using it:
   * the workbench remounts when the run it is showing changes, its destroy called `replaceChildren`,
   * and the entire conversation left the document. There was no error, no empty state and nothing on
   * screen: the composer simply stopped existing.
   */
  /**
   * Re-read every tab's name, without touching the arrangement.
   *
   * A panel's `name` reads the message catalogue on every access, but a tab's text was set once when
   * the tab was drawn. Rebuilding the dock to change a word would throw away the arrangement somebody
   * made, every panel's scroll position, and anything a panel is holding — so the words are replaced
   * in place and nothing else moves.
   */
  refreshTitles(): void {
    for (const button of this.root.querySelectorAll<HTMLElement>(".wb-tab-handle")) {
      const type = button.dataset["panelType"];
      const definition = type === undefined ? undefined : this.registry.get(type);
      // A type the registry no longer knows keeps whatever the tab said, rather than going blank.
      if (definition !== undefined) button.textContent = definition.name;
    }
    for (const summary of this.root.querySelectorAll<HTMLElement>("[data-menu-for]")) {
      const held = this.mounted.get(summary.dataset["menuFor"] ?? "");
      if (held !== undefined) summary.setAttribute("aria-label", t("app.panelMenu", { name: held.definition.name }));
    }
  }

  destroy(): void {
    for (const held of this.mounted.values()) {
      this.releaseMounted(held);
    }
    this.mounted.clear();
    this.observer?.disconnect();
    this.observer = null;
    this.bodyWatcher?.disconnect();
    this.bodyWatcher = null;
    this.watched.clear();
    this.root.replaceChildren();
  }
}

/* ------------------------------------------------------------------------------------ helpers */

/*
 * A maximised panel with a way back out.
 *
 * It had no title, no restore control and nothing focusable, so a keyboard user who maximised a panel had
 * no element to be on and nothing to press: a trap. The title names what is maximised, and the restore
 * button is where focus goes, so the shortcut and a plain Enter both bring the arrangement back.
 */
function wrapMaximised(frame: HTMLElement, name: string, restore: () => void): HTMLElement {
  const box = element("div", "wb-tabset is-maximised");
  const bar = element("div", "wb-titlebar");
  bar.append(element("span", "wb-maximised-name", name));
  const back = element("button", "wb-bar-button wb-restore", t("layout.restoreMaximised")) as HTMLButtonElement;
  back.type = "button";
  back.setAttribute("aria-label", format("layout.restoreMaximisedLabel", { name }));
  back.addEventListener("click", restore);
  bar.append(back);
  const body = element("div", "wb-tabset-body");
  body.append(frame);
  box.append(bar, body);
  return box;
}

function splitList(node: DockNode): Array<{ splitID: string; ratio: number }> {
  if (node.kind === "tabset") return [];
  return [
    { splitID: node.splitID, ratio: node.ratio },
    ...splitList(node.a),
    ...splitList(node.b),
  ];
}

function splitRatio(node: DockNode, splitID: string): number {
  return splitList(node).find((item) => item.splitID === splitID)?.ratio ?? 0.5;
}

const arrowZone = (key: string): DropZone | null =>
  key === "ArrowLeft"
    ? "left"
    : key === "ArrowRight"
      ? "right"
      : key === "ArrowUp"
        ? "top"
        : key === "ArrowDown"
          ? "bottom"
          : null;

/** The rectangle a drop would fill, for the highlight. */
export function zoneRect(rect: Rect, zone: DropZone): Rect {
  switch (zone) {
    case "left":
      return { ...rect, width: rect.width / 2 };
    case "right":
      return { ...rect, x: rect.x + rect.width / 2, width: rect.width / 2 };
    case "top":
      return { ...rect, height: rect.height / 2 };
    case "bottom":
      return { ...rect, y: rect.y + rect.height / 2, height: rect.height / 2 };
    case "center":
      return rect;
  }
}

function rectOf(node: HTMLElement): Rect | null {
  if (typeof node.getBoundingClientRect !== "function") return null;
  const box = node.getBoundingClientRect();
  return { x: box.left, y: box.top, width: box.width, height: box.height };
}

/**
 * Storage that survives a browser refusing it.
 *
 * A private window throws on `localStorage` rather than returning null, and a workspace that cannot
 * remember an arrangement should still open.
 */
function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* A workspace that cannot save its layout still works; one that throws here does not. */
  }
}

const cssEscape = (value: string): string =>
  typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(value) : value.replace(/"/g, '\\"');
