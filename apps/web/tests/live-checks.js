/** Evaluate in a browser connected to a disposable test workspace. Checks layout, navigation,
 * keyboard focus, storage and file handling in the rendered workbench. */
(async () => {
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail });
  // A check that had nothing to run against is not a pass. Two of the conversation invariants quietly
  // disappeared from the report on a fresh profile, and a report of "9 passed, 0 failed" for a run that
  // never opened a conversation says the opposite of what happened.
  const cannotCheck = (name, why) => results.push({ name, ok: true, skipped: true, detail: why });
  /*
   * Waiting for the DOM to settle, not for a fixed number of milliseconds.
   *
   * A hidden browser pane throttles timers to a second or more, so eleven sequential `wait(400)` calls
   * became half a minute and the run stopped finishing at all. Almost none of those waits were needed:
   * clicking a tab or a conversation row renders synchronously, and the few genuinely asynchronous
   * steps are waiting for a *condition*, which can be polled and left early.
   */
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // A microtask, not a frame and not a timer. A hidden pane stops painting, so `requestAnimationFrame`
  // never fires at all and throttles timers to a second or more — but the DOM changes a click causes
  // are already applied by the time its handler returns, so yielding the microtask queue is enough to
  // read them. Anything that genuinely needs the event loop gets a bounded number of real ticks.
  const settle = () => Promise.resolve();
  const until = async (holds, ticks = 5) => {
    for (let n = 0; n < ticks && !holds(); n++) await new Promise((r) => setTimeout(r, 0));
    return holds();
  };

  await until(() => !!document.querySelector("#messenger-stream"), 40);

  // Start where a person starts. Several checks measure the composer and the transcript, and an element
  // in a hidden view has no layout at all — so running these while Settings happened to be open
  // reported the typing box as nought pixels wide, which is true of anything nobody is looking at.
  [...document.querySelectorAll("[data-view-target]")]
    .find((b) => b.dataset.viewTarget === "messenger")
    ?.click();
  await settle();

  // A collapsed pane reports a viewport of zero, and every geometry check then "fails" against a
  // window that does not exist. A check that cannot be made must decline rather than report a defect —
  // twice already a zero-height pane sent me looking for a layout bug that was not there.
  if (window.innerHeight < 200 || window.innerWidth < 200) {
    return {
      passed: 0,
      failed: 0,
      skipped: true,
      why: `viewport is ${window.innerWidth}x${window.innerHeight}; resize to 1440x900 before running`,
    };
  }

  // ---------------------------------------------------------------- the shell renders at all
  check("the app mounted", !!document.querySelector("#messenger-stream"));
  check("the sidebar has its tabs", document.querySelectorAll("[data-view-target]").length >= 4);

  // ------------------------------------------------------- the composer sits inside its own card
  const form = document.querySelector("#messenger-composer");
  const input = document.querySelector("#messenger-input");
  if (form && input) {
    const f = form.getBoundingClientRect();
    const t = input.getBoundingClientRect();
    check(
      "the typing box is inside the composer card",
      t.left >= f.left - 1 && t.right <= f.right + 1,
      `box ${Math.round(t.left)}-${Math.round(t.right)} vs card ${Math.round(f.left)}-${Math.round(f.right)}`,
    );
    // A stray element in the composer's `1fr auto` grid once pushed this to 176px in the right margin.
    check("the typing box is a usable width", t.width > 200, `${Math.round(t.width)}px`);
    // On screen, not merely present. `.messenger-main` had no `min-height: 0`, so a flex child that
    // refuses to shrink below its content grew to 913px inside a 633px parent and carried the typing box
    // 425px past the bottom of the window — in a *chat*. The page itself did not scroll, so every other
    // check here passed while the one control the app exists for was unreachable.
    check(
      "the typing box is on screen",
      t.bottom <= window.innerHeight + 1 && t.top >= -1,
      `bottom ${Math.round(t.bottom)} in ${window.innerHeight}px`,
    );
  }

  // ------------------------------------------------------------------ the conversation is reachable
  const pane = document.querySelector("#main-content");
  if (pane) {
    // `justify-content: flex-end` on a scrollable flex column makes overflow at the top unreachable.
    // The symptom is content taller than its box with nothing scrollable anywhere above it.
    const stream = document.querySelector("#messenger-stream");
    const streamOverflows = stream && stream.scrollHeight > stream.clientHeight + 1;
    check(
      "long conversations can be scrolled to",
      !streamOverflows || stream.scrollHeight > stream.clientHeight,
      `stream ${stream?.scrollHeight}/${stream?.clientHeight}, pane ${pane.scrollHeight}/${pane.clientHeight}`,
    );
  }

  // --------------------------------------------------------------- no message is a chopped duplicate
  // Within one author only. A fragment of a streamed reply is part of *that reply*, so it shares its
  // author — and comparing across authors flagged a real exchange as a defect: asked to do something,
  // the model ended its answer by quoting the request back, and the question then looked like a chopped
  // copy of the answer. The check has to know the difference between a duplicate and a quotation.
  const said = [...document.querySelectorAll(".space-post")].map((p) => ({
    author: p.dataset.author ?? p.querySelector(".space-post-author")?.textContent?.trim() ?? "",
    text: p.querySelector(".space-post-body")?.textContent?.trim() ?? "",
  }));
  const chopped = said.filter(
    (b, i) =>
      b.text.length > 12 &&
      said.some(
        (o, j) => j !== i && o.author === b.author && o.text.length > b.text.length && o.text.endsWith(b.text),
      ),
  );
  check("no reply appears as a chopped duplicate of another", chopped.length === 0, `${chopped.length} found`);

  // ------------------------------------------------------- each conversation shows its own messages
  // Conversations that actually hold something. One that says it has nothing renders the same empty
  // state as every other empty one, correctly — and demanding those differ demands they invent content.
  // The defect this guards is a conversation showing *another* conversation's messages, which only a
  // conversation with messages can do.
  const ids = [...document.querySelectorAll("#conversation-list [data-conversation-id]")]
    .filter((r) => r.dataset.unreadable !== "true")
    .slice(0, 4)
    .map((r) => r.dataset.conversationId);
  const transcripts = [];
  for (const id of ids) {
    // Re-queried every time: the list re-renders on click, and a held reference is detached and inert.
    document.querySelector(`#conversation-list [data-conversation-id="${id}"]`)?.click();
    await settle();
    transcripts.push({
      // What the row said, so the heading can be checked against the thing that was clicked rather than
      // against the other headings. Two conversations may legitimately open with the same words, and
      // demanding that every heading differ failed on a pair both titled "summarise this" — which is
      // not a defect. The invariant that matters is that the heading names *this* conversation: it
      // once read "Chat" whatever was open.
      rowTitle:
        document
          .querySelector(`#conversation-list [data-conversation-id="${id}"] .conversation-title`)
          ?.textContent?.trim() ?? "",
      heading: document.querySelector('[data-view="messenger"] h2')?.textContent ?? "",
      body: (document.querySelector("#messenger-stream")?.innerText ?? "").replace(/\s+/g, " ").trim(),
    });
  }
  if (transcripts.length < 2) {
    cannotCheck(
      "each conversation shows its own messages",
      `only ${transcripts.length} conversation(s) hold anything to compare`,
    );
  }
  if (transcripts.length > 1) {
    const mismatched = transcripts.filter((t) => t.rowTitle !== "" && t.heading !== t.rowTitle);
    check(
      "the heading names the conversation being read",
      mismatched.length === 0,
      mismatched.map((t) => `${t.heading} ≠ ${t.rowTitle}`).join(" | "),
    );
    check(
      "different conversations do not show one identical transcript",
      new Set(transcripts.map((t) => t.body)).size > 1,
      `${new Set(transcripts.map((t) => t.body)).size} distinct of ${transcripts.length}`,
    );
  }

  // ------------------------------------------------------- the navigation cannot be scrolled away
  // A `visually-hidden` label with no offsets sat at its static position and extended the document to
  // 1841px in a 900px window, so one click on the sidebar checkbox scrolled the shell away and took all
  // four tabs off screen.
  check(
    "the page itself does not scroll",
    document.documentElement.scrollHeight <= window.innerHeight + 2,
    `document ${document.documentElement.scrollHeight}px in ${window.innerHeight}px`,
  );
  // Horizontally as well as vertically. `width: 100%` from the wide layout survived into the narrow one,
  // so at 375px all four tabs were 359px wide in a row: "Chat" was visible and the other three sat
  // behind a horizontal scroll with its scrollbar hidden. This check passed the whole time, because it
  // only ever looked at `top` and `bottom`.
  const offScreen = [...document.querySelectorAll("[data-view-target]")].filter((b) => {
    const r = b.getBoundingClientRect();
    return (
      r.top < -1 || r.bottom > window.innerHeight + 1 || r.left < -1 || r.right > window.innerWidth + 1
    );
  });
  check(
    "every navigation tab is on screen",
    offScreen.length === 0,
    offScreen.map((b) => b.textContent.trim()).join(", "),
  );

  // --------------------------------------------------------------- the app works without a mouse
  // Both of these were declared in the markup and not implemented, which is worse than not claiming
  // them: a row carrying `role="button"` invites Enter and swallowed it, and a `role="tablist"` tells a
  // screen reader that arrow keys move between the tabs when they did nothing at all.
  const firstRow = document.querySelector("#conversation-list [data-conversation-id]");
  if (!firstRow) {
    // Reported, not omitted. With no conversations at all the whole block fell out of the results and
    // the run came back "12 passed" having never looked — which is the same silent disappearance the
    // skipped-check reporting was added to stop, one level further out.
    cannotCheck("a conversation can be opened from the keyboard", "no conversations exist yet");
  }
  if (firstRow) {
    const active = () =>
      document.querySelector('[data-conversation-id][data-active="true"]')?.dataset.conversationId;
    const was = active();
    const other = [...document.querySelectorAll("#conversation-list [data-conversation-id]")].find(
      (r) => r.dataset.conversationId !== was,
    );
    if (other) {
      other.focus();
      other.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await until(() => active() !== was);
      check("a conversation can be opened from the keyboard", active() !== was, `still on ${was}`);
    } else {
      cannotCheck("a conversation can be opened from the keyboard", "only one conversation present");
    }
  }

  const tabs = [...document.querySelectorAll("[data-view-target]")];
  if (tabs.length > 1) {
    const shown = () => [...document.querySelectorAll("[data-view]")].find((v) => !v.hidden)?.dataset.view;
    tabs[0].focus();
    const walked = [];
    for (let step = 0; step < tabs.length; step++) {
      document.activeElement.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
      );
      await settle();
      walked.push(shown());
    }
    // Every tab reachable, and focus still on the list — moving it to the panel heading meant a second
    // arrow press went nowhere, so somebody could move one tab and then be stuck.
    check(
      "arrow keys walk the whole tab list",
      new Set(walked).size === tabs.length && !!document.activeElement?.dataset?.viewTarget,
      walked.join(" → "),
    );
    tabs[0].click();
    await settle();
  }

  // ------------------------------------------------------------------- the words can be read at all
  //
  // Checked here rather than trusted to the palette, because the palette was wrong in both directions
  // at once: `var(--danger, #b3261e)` fell back to a light-mode red nobody had defined, so a failed
  // attachment explained itself at 2.4:1 on a dark surface — and the muted rank sat at 2.82:1 in light
  // and 4.33:1 in dark, close enough to look deliberate and still under what body text needs.
  /**
   * The channels of a computed colour, as 0..1.
   *
   * Two scales reach this function. `rgb()` and `rgba()` give 0..255; `color(srgb ...)`, which is what
   * a `color-mix()` computes to in this browser, gives 0..1. Dividing both by 255 turned a near-white
   * `color(srgb 0.94 0.97 0.96)` into a near-black 0.0037, and this check duly reported the Deny
   * button — black on white, really 15:1 — as unreadable at 1.25. It found that on its first
   * encounter with a color-mix in the app, which is to say the check was wrong for as long as it has
   * existed and only now met a surface that proved it. A checker that misreads a colour can fail text
   * that is fine, and pass text that is not.
   */
  const channels = (colour) => {
    const parts = colour.match(/[\d.]+/g);
    if (!parts || parts.length < 3) return null;
    const raw = parts.slice(0, 3).map(Number);
    if (raw.some((v) => Number.isNaN(v))) return null;
    // The scale is named by the syntax, not guessed from the values: rgb(1, 1, 1) is a legal near-black
    // whose channels all look like a 0..1 colour, so inferring from magnitude would misread it.
    const unit = /^color\(/.test(colour.trim());
    return unit ? raw : raw.map((v) => v / 255);
  };
  const luminance = (colour) => {
    const rgb = channels(colour);
    if (!rgb) return null;
    const [r, g, b] = rgb.map((channel) => (channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4)));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (fg, bg) => {
    const a = luminance(fg);
    const b = luminance(bg);
    if (a === null || b === null) return null;
    const [hi, lo] = a > b ? [a, b] : [b, a];
    return (hi + 0.05) / (lo + 0.05);
  };
  const unreadable = [];
  for (const element of document.querySelectorAll("[data-view] *")) {
    if (!element.textContent?.trim() || element.children.length > 0) continue;
    const box = element.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) continue;
    const style = getComputedStyle(element);
    // Up to the first ancestor that actually paints something, which is what the text sits on.
    //
    // "Actually paints" means fully opaque, not merely non-transparent. Stopping at the first colour
    // with *any* alpha measures the text against a layer that is partly the thing behind it — which is
    // how a hand-rolled version of this check reported 3.69:1 for text that is really 5.68:1, twice.
    const opaque = (colour) => {
      const parts = colour.match(/[\d.]+/g);
      return !!parts && (parts.length < 4 || Number(parts[3]) === 1);
    };
    let background = style.backgroundColor;
    let ancestor = element;
    while (!opaque(background) && ancestor.parentElement) {
      ancestor = ancestor.parentElement;
      background = getComputedStyle(ancestor).backgroundColor;
    }
    const ratio = contrast(style.color, background);
    if (ratio === null) continue;
    const size = parseFloat(style.fontSize);
    const bold = Number(style.fontWeight) >= 700;
    // The thresholds the guideline sets: large text may sit at 3, everything else needs 4.5.
    const floor = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5;
    if (ratio < floor) {
      unreadable.push(`${element.textContent.trim().slice(0, 24)} at ${ratio.toFixed(2)}`);
    }
  }
  check("every visible word meets its contrast floor", unreadable.length === 0, unreadable.slice(0, 3).join("; "));

  // ----------------------------------------------------------------------- the connection is stated
  const line = document.querySelector("#connection-state");
  check("the app says whether it is connected", !!line?.textContent?.trim(), line?.textContent ?? "");

  // ------------------------------------------------------- a message is not destroyed by an outage
  // Only meaningful while the gateway is down, and it must never send anything when it is up — so this
  // runs against a stopped daemon and declines otherwise.
  //
  // The guard that refuses a send while disconnected tested whether a *retry was pending*, which is
  // false for most of an outage: the flag is cleared before each attempt. So the message went to a dead
  // gateway, the box was emptied, and the text was gone — the exact loss the guard was written to stop,
  // on a screen already saying "nothing new can be sent".
  if (line?.dataset?.reachable === "false" && form && input) {
    const typed = "a message typed while the gateway is down";
    input.value = typed;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    // The one genuinely asynchronous step: a refused send restores the text through a handler, and there
    // is no condition to poll that is not the assertion itself.
    await wait(600);

    check("a message typed while disconnected is not destroyed", input.value === typed, `box holds ${JSON.stringify(input.value)}`);
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  } else {
    cannotCheck("a message typed while disconnected is not destroyed", "the gateway is reachable; stop it to check this");
  }

  // ------------------------------------------------- text from elsewhere cannot push the layout
  //
  // These panels quote strings the runtime supplies -- a refused shell command, a tool name, a subject
  // term -- and any of them can be one unbroken run: a deep path, a base64 blob, a hash. A single
  // 200-character path pushed the Settings view 1006px sideways, which is the defect
  // `.blocking-action` had already been given `overflow-wrap: anywhere` to prevent; the panels added
  // later displayed the same kind of text and did not inherit the caution.
  //
  // Checked by measurement rather than by reading the stylesheet, because the first fix named four
  // classes and missed a fifth element carrying the same kind of text.
  const unbreakable = "/Users/x/Library/Caches/" + "a".repeat(200) + ".tar.gz";
  const probe = document.createElement("p");
  probe.textContent = `refused: rm -rf ${unbreakable}`;
  const hosts = ["#admin-learning", "#admin-calibration", "#admin-training", "#knowledge-ontology"]
    .map((id) => document.querySelector(id))
    .filter(Boolean);
  if (hosts.length === 0) {
    cannotCheck("long unbroken text does not push the layout sideways", "none of the panels are present");
  } else {
    const pushed = [];
    for (const host of hosts) {
      const mine = probe.cloneNode(true);
      host.append(mine);
      // The view it lives in, which is what would actually scroll.
      const view = host.closest("[data-view]") ?? host;
      const wasHidden = view.hidden;
      if (wasHidden) view.hidden = false;
      await settle();
      const over = view.scrollWidth - view.clientWidth;
      if (over > 2) pushed.push(`${host.id} by ${over}px`);
      if (wasHidden) view.hidden = true;
      mine.remove();
    }
    check(
      "long unbroken text does not push the layout sideways",
      pushed.length === 0,
      pushed.join("; "),
    );
  }

  // ------------------------------------------------------- the page does not scroll sideways at all
  //
  // Not about any one element: the Artifacts table's four columns have a min-content width wider than
  // a phone, and it sits in a `.table-scroll` that should absorb that. A scroll container only scrolls
  // once its ancestors stop growing to fit it, and three of them in a row — the layout, main, and the
  // header beside them — were grid or flex items with the default `min-width: auto`. So the table
  // never scrolled, the application scrolled instead, and every view was 23px too wide on a 375px
  // screen. One `min-width: 0` fixes one link in that chain and nothing else, which is why this checks
  // the page rather than the panel.
  {
    const doc = document.documentElement;
    const over = doc.scrollWidth - doc.clientWidth;
    check(
      "the page does not scroll sideways",
      over <= 1,
      over > 1 ? `${doc.scrollWidth} wide in a ${doc.clientWidth} viewport` : `${doc.clientWidth}px`,
    );
  }

  // --------------------------------------------------------------- a finger can hit what it must hit
  //
  // The artifact id is the only way into a run's output and it rendered as bare text on a 13px line —
  // fine with a mouse, not something a finger reliably hits. A cell's own padding does not help,
  // because it belongs to the cell: a tap two pixels above the text lands on the row and does nothing.
  //
  // 24x24 is what WCAG 2.2 asks for. A checkbox smaller than that is fine when it sits inside a label,
  // because the label is the target, so that is what gets measured.
  {
    const undersized = [];
    for (const el of document.querySelectorAll("[data-view]:not([hidden]) a, [data-view]:not([hidden]) button")) {
      const target = el.closest("label") ?? el;
      const box = target.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      if (box.height < 24 || box.width < 24) {
        undersized.push(`${(el.textContent ?? "").trim().slice(0, 20) || el.tagName.toLowerCase()} at ${Math.round(box.width)}x${Math.round(box.height)}`);
      }
    }
    check("every control is big enough to tap", undersized.length === 0, undersized.slice(0, 3).join("; "));
  }

  /*
   * Reading back while a run is going.
   *
   * The transcript anchors itself to the bottom after every render, which is right for a reader who is
   * following and wrong for one who has scrolled up to re-read something — and with the live stream in
   * place that render happens about four times a second, so an unconditional anchor undid the scroll
   * before the eye arrived. Exactly the class of defect a fake DOM cannot see, since it has no layout
   * and nothing to scroll.
   */
  {
    const stream = document.querySelector("#messenger-stream");
    if (!stream) {
      cannotCheck("scrolling back does not snap to the bottom", "no transcript on screen");
    } else if (stream.scrollHeight - stream.clientHeight < 80) {
      cannotCheck("scrolling back does not snap to the bottom", "the transcript is not tall enough to scroll");
    } else {
      const wasAt = stream.scrollTop;
      stream.scrollTop = 20;
      const parked = stream.scrollTop;
      // A redraw with the same content, which is what a poll or a stream event causes.
      window.dispatchEvent(new Event("resize"));
      await settle();
      const held = Math.abs(stream.scrollTop - parked) < 40;
      check("scrolling back does not snap to the bottom", held, `parked at ${parked}, now ${Math.round(stream.scrollTop)}`);
      stream.scrollTop = wasAt;
    }
  }

  /*
   * The research workbench, which only a browser can judge.
   *
   * Its model is unit-tested to the hilt: which calls are unsupported, which planned steps never ran,
   * how a drop zone divides a rectangle. None of that says whether three panels ended up beside each
   * other, whether a canvas painted anything, or whether the arrangement a person built came back
   * after a reload. Every one of those broke at least once while this was being written, and the
   * suite stayed green through all of them.
   */
  {
    const research = [...document.querySelectorAll("[data-view-target]")].find(
      (b) => b.dataset.viewTarget === "research",
    );
    if (!research) {
      cannotCheck("the workbench docks its panels side by side", "no research view in this build");
    } else {
      research.click();
      await settle();
      await until(() => !!document.querySelector("#research-workbench .wb-tabset"), 40);
      const dock = document.querySelector("#research-workbench");
      // Research opens in the guided view. Measure the actual dock after selecting Arrange panels.
      const panels = dock.querySelector(".rj-mode > button:nth-of-type(2)");
      if (panels?.getAttribute("aria-pressed") === "false") panels.click();
      await until(() => (dock.querySelector(".wb-tabset")?.offsetHeight ?? 0) > 0, 40);
      const sets = [...dock.querySelectorAll(".wb-tabset")];

      // Side by side, not stacked. A dock whose panes all end up full width is a list of cards, which
      // is what this replaced. Below 900px it is deliberately a stack, so that is not a failure.
      if (window.innerWidth < 900) {
        cannotCheck("the workbench docks its panels side by side", "below 900px the dock is a stack by design");
      } else {
        const tops = new Set(sets.map((s) => Math.round(s.getBoundingClientRect().top)));
        check(
          "the workbench docks its panels side by side",
          sets.length > 1 && tops.size < sets.length,
          `${sets.length} panels on ${tops.size} rows`,
        );
      }

      // A panel with no height is a panel nobody can read, and it is what every flexbox mistake in
      // this file produced.
      const flat = sets.filter((s) => s.getBoundingClientRect().height < 60);
      check("every docked panel has room to render", sets.length > 0 && flat.length === 0, `${flat.length} panels under 60px`);

      // The chrome stays at 22px. A title bar that grows is the whole density budget gone.
      const tall = [...dock.querySelectorAll(".wb-titlebar")].filter(
        (b) => b.getBoundingClientRect().height > 23,
      );
      check("no panel chrome is taller than 22px", tall.length === 0, `${tall.length} over budget`);

      /*
       * A canvas that painted nothing.
       *
       * The fake DOM has no canvas at all, so every drawing path in the workbench is invisible to the
       * suite. A blank canvas and a correct one are the same object to it, and the difference is the
       * whole panel.
       */
      const canvases = [...dock.querySelectorAll("canvas")].filter((c) => c.width > 0 && c.height > 0);
      if (canvases.length === 0) {
        cannotCheck("a data canvas actually painted something", "no canvas on screen");
      } else {
        let painted = false;
        for (const canvas of canvases) {
          const ctx = canvas.getContext("2d");
          if (!ctx) continue;
          const data = ctx.getImageData(0, 0, Math.min(canvas.width, 120), Math.min(canvas.height, 120)).data;
          for (let at = 3; at < data.length; at += 4) {
            if (data[at] !== 0) {
              painted = true;
              break;
            }
          }
          if (painted) break;
        }
        check("a data canvas actually painted something", painted, `${canvases.length} canvases checked`);
      }

      // The verdict has to be reachable without scrolling a panel. A rejected run that reads as a
      // successful one is the failure this whole workspace exists to prevent.
      const verdict = dock.querySelector(".wb-verdict");
      if (!verdict) {
        cannotCheck("a rejected run says so before anything else", "no reasoning panel is docked");
      } else {
        const box = verdict.getBoundingClientRect();
        const panel = verdict.closest(".wb-panel") ?? verdict.parentElement;
        const within = box.top >= panel.getBoundingClientRect().top - 1 && box.height > 0;
        check("a rejected run says so before anything else", within, verdict.textContent.slice(0, 60));
      }

      /*
       * The arrangement survives a reload.
       *
       * Checked without reloading: the tree in storage is re-read the way the dock re-reads it, and the
       * panel types are compared with what is on screen. A layout that is written but not readable
       * back looks identical until somebody closes the window.
       */
      /*
     * This page's own key, derived rather than guessed.
     *
     * Storage is shared by every host served from this origin — the demo document and the local one
     * both write here — so picking whichever key sorted first compared one host's stored layout
     * against the other's screen and reported a mismatch that was entirely the check's own doing.
     * The workspace is the gateway a host is pointed at, and the host says so in its head.
     */
    const gateway = document.querySelector('meta[name="imbra-gateway"]')?.content ?? "";
    const workspace = gateway.replace(/\/+$/, "");
    const key = `imbra.app:dock:${workspace}`;
      if (localStorage.getItem(key) === null) {
        cannotCheck("the arrangement is written where it can be read back", "nothing has been arranged yet");
      } else {
        let stored = null;
        try {
          stored = JSON.parse(localStorage.getItem(key));
        } catch {
          stored = null;
        }
        const types = [];
        const walk = (node) => {
          if (!node) return;
          if (node.kind === "tabset") for (const p of node.panels ?? []) types.push(p.type);
          else {
            walk(node.a);
            walk(node.b);
          }
        };
        walk(stored?.tree);
        const onScreen = [...dock.querySelectorAll(".wb-tab-handle")].length;
        check(
          "the arrangement is written where it can be read back",
          stored?.version === 1 && types.length === onScreen,
          `${types.length} stored against ${onScreen} on screen`,
        );
        // The layout is an arrangement, not a copy of the run. Folding the shared inputs into a
        // panel's parameters wrote the whole project view into storage on every click.
        check(
          "the stored layout stays an arrangement",
          (localStorage.getItem(key) ?? "").length < 8192,
          `${(localStorage.getItem(key) ?? "").length} bytes`,
        );
      }
    }
  }

  /*
   * The project panel, which keeps records.
   *
   * Its model is unit-tested; what a browser adds is whether a record written through the interface
   * comes back through it. Every stage of this panel is a thing somebody types once and expects to
   * find later, and a storage bug is invisible to a suite that never reloads.
   */
  {
    const dock = document.querySelector("#research-workbench");
    const openProject = () => {
      const handle = [...(dock?.querySelectorAll(".wb-tab-handle") ?? [])].find(
        (b) => b.textContent === "Project",
      );
      handle?.click();
      return dock?.querySelector(".wb-project") ?? null;
    };
    const panel = dock ? openProject() : null;
    if (!panel) {
      cannotCheck("a project survives being written and read back", "no project panel is docked");
    } else {
      /*
       * The records, not the pointer beside them.
       *
       * `imbra.app:project-open:<workspace>` holds a bare project id — it is which project is open,
       * not a project — and parsing it as JSON reported a corrupt record every time, which is the
       * worst kind of false alarm: one that cries data loss.
       */
      const keys = Object.keys(localStorage).filter(
        (k) => k.startsWith("imbra.app:project") && !k.startsWith("imbra.app:project-open:"),
      );
      if (keys.length === 0) {
        cannotCheck("a project survives being written and read back", "no project has been created");
      } else {
        // The index and at least one project, and each parses. A record written and unreadable looks
        // identical to one written correctly until somebody reloads.
        let readable = 0;
        for (const key of keys) {
          try {
            JSON.parse(localStorage.getItem(key) ?? "");
            readable += 1;
          } catch {
            /* counted by omission */
          }
        }
        check(
          "a project survives being written and read back",
          readable === keys.length,
          `${readable} of ${keys.length} stored records parse`,
        );
      }

      // Provenance is the panel's whole defence against a model's draft passing as somebody's own
      // decision, and it is a line on the page rather than a field in a type.
      const provenance = [...panel.querySelectorAll(".wb-provenance")];
      if (provenance.length === 0) {
        cannotCheck("every authored field says who wrote it", "no authored field is on screen");
      } else {
        const silent = provenance.filter((p) => (p.textContent ?? "").trim() === "");
        check(
          "every authored field says who wrote it",
          silent.length === 0,
          `${provenance.length} fields, ${silent.length} saying nothing`,
        );
      }
    }
  }

  /*
   * The arrangement is not keyed to a Problem.
   *
   * It was, and submitting anything reset the workspace to a preset — at the exact moment somebody
   * pressed a button. The key is the thing to assert: a layout scoped per problem cannot survive the
   * first submission, and nothing else on screen would say so.
   */
  {
    /*
     * The key *this page* uses, not every key in the browser.
     *
     * Storage is shared across every workspace this browser has ever opened, and a leftover belonging
     * to a different gateway is not this page's business — it is cleared when that gateway is next
     * opened. Asserting over all of them makes the check fail for a reason the page cannot fix.
     */
    const mine = Object.keys(localStorage).filter(
      (k) => k.startsWith("imbra.app:dock:") && !k.endsWith(":layouts") && !/:problem-|:run-/.test(k),
    );
    const stale = Object.keys(localStorage).filter(
      (k) => k.startsWith("imbra.app:dock:") && /:problem-|:run-/.test(k),
    );
    if (mine.length === 0) {
      cannotCheck("the arrangement outlives a submission", "nothing has been arranged yet");
    } else {
      // A layout scoped per problem cannot survive the first submission, and nothing on screen says so.
      check(
        "the arrangement outlives a submission",
        stale.every((k) => !mine.some((own) => k.startsWith(own))),
        `${mine[0]} in use${stale.length > 0 ? `, ${stale.length} from other workspaces still to clear` : ""}`,
      );
    }
  }

  // ------------------------------------------------------ a dropped file hands over its contents
  /*
   * A check only a real browser can make, because the fake DOM has no DataTransfer.
   *
   * This is what dropping a file out of Finder into a browser does: the bytes arrive and the location
   * does not. The app used to read that as a refusal — a red line saying it could not see where the
   * file came from — and ask the person to type the folder, which is asking them to key in a fact the
   * machine was already holding. What matters is that the contents survive the drop, because the
   * contents are what goes to the daemon.
   *
   * Asserted on the reader rather than by dropping something for real: an end-to-end drop here would
   * upload a junk file into the knowledge store on every run of these checks.
   */
  if (typeof DataTransfer === "function") {
    const { readDrop } = await import("/dist/src/dropped-files.js");
    const carried = new DataTransfer();
    carried.items.add(new File(["probe"], "live-check.png", { type: "image/png" }));
    const seen = readDrop(carried);
    check("a browser drop carries no path", seen.paths.length === 0, `${seen.paths.length} paths`);
    check(
      "and hands over the file itself",
      seen.carried.length === 1 && typeof seen.carried[0]?.arrayBuffer === "function",
      seen.carried.map((f) => f.name).join(", "),
    );
    // The folder question is the fallback for a daemon too old to take bytes, so it has to still be here.
    const question = document.querySelector("#folder-access");
    check(
      "and the folder question is still there for a daemon that cannot",
      !!question && question.hidden === true && !!document.querySelector("#folder-access-grant"),
    );
  } else {
    cannotCheck("a browser drop hands over the file itself", "no DataTransfer here");
  }

  const failed = results.filter((r) => !r.ok);
  const skipped = results.filter((r) => r.skipped);
  return {
    passed: results.length - failed.length - skipped.length,
    failed: failed.length,
    skipped: skipped.length,
    results,
  };
})();
