import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

/*
 * The tab pattern, whole.
 *
 * The navigation had half of it: `role="tablist"`, `role="tab"`, `aria-selected`, and a roving
 * tabindex whose arrow keys and Home key all work. What it did not have was any association between a
 * tab and the panel it opens -- no `aria-controls`, and the panels carried neither `role="tabpanel"`
 * nor a label.
 *
 * Half a pattern is worse here than none. A screen reader announces "tab, 3 of 5, selected", the
 * reader activates it, and nothing says what appeared or that they are now inside it. The visual
 * version of the same navigation says all of that simply by being on screen.
 *

 * Checked across every page this repository owns that ships this navigation, because the markup is
 * duplicated in each and fixing one is how the others drift. `demo.html` ships it too and belongs to
 * work in flight from another session; wiring it is that session's to do, since editing a file
 * somebody is holding open is how two people lose an afternoon.
 */
/*
 * The pages this repository owns.  ships the same navigation and belongs to work in
 * flight from another session; wiring it there is that session's to do, and editing a file somebody
 * is holding open is how two people lose an afternoon.
 */
const PAGES = ["local.html", "index.html", "production.html"];

for (const name of PAGES) {
  test(`${name}: every tab names the panel it opens, and every panel names its tab`, () => {
    const page = readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
    const tabs = [...page.matchAll(/<button[^>]*role="tab"[^>]*>/g)].map((m) => m[0]);
    /*
     * Counted against the views that exist rather than against a number typed here.
     *
     * It asserted five, which went stale the moment a view stopped being one — the workbench moved
     * beside the conversation and the test failed for the tab that was deliberately removed. What it
     * is actually about is the correspondence, and that is checked in both directions below.
     */
    const panels = [...page.matchAll(/<section id="(panel-[a-z]+)"[^>]*role="tabpanel"/g)].map((m) => m[1]);
    assert.ok(tabs.length >= 2, `a tablist of ${tabs.length} is not a tablist`);
    assert.equal(tabs.length, panels.length, "every view has a tab and every tab has a view");

    for (const tab of tabs) {
      const id = /id="(tab-[a-z]+)"/.exec(tab)?.[1];
      const controls = /aria-controls="(panel-[a-z]+)"/.exec(tab)?.[1];
      assert.ok(id, `a tab with no id: ${tab.slice(0, 70)}`);
      assert.ok(controls, `a tab that names no panel: ${tab.slice(0, 70)}`);
      assert.equal(controls, id.replace("tab-", "panel-"), "a tab must point at its own panel");

      const panel = new RegExp(`<section id="${controls}"[^>]*>`).exec(page)?.[0];
      assert.ok(panel, `${controls} is named by a tab and does not exist`);
      assert.match(panel, /role="tabpanel"/, `${controls} is opened by a tab and does not say it is one`);
      assert.match(panel, new RegExp(`aria-labelledby="${id}"`), `${controls} does not name the tab that opens it`);
    }

    // The other direction: a panel with `role="tabpanel"` and no tab is a screen nobody can reach.
    const named = new Set(tabs.map((tab) => /aria-controls="(panel-[a-z]+)"/.exec(tab)?.[1]));
    for (const panel of panels) {
      assert.ok(named.has(panel), `${panel} says it is a tabpanel and no tab opens it`);
    }
  });
}

for (const name of PAGES) {
  test(`${name}: the workbench is beside the conversation, not behind a tab`, () => {
    /*
     * It was a view of its own, and using it showed why that was wrong: the panels read a run, the run
     * is started by typing in the chat, and the plan is edited by typing — so every question about
     * what just happened cost a trip to another screen and back.
     *
     * Asserted on the markup because that is where it would quietly come undone: a mount point is one
     * line, and moving it back into a section of its own would break nothing that runs.
     */
    const page = readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
    const chat = /<section id="panel-messenger"[\s\S]*?\n          <\/section>/.exec(page)?.[0];
    assert.ok(chat, "the chat view must exist");
    assert.match(chat, /id="research-workbench"/, "the workbench mounts inside the chat view");
    assert.match(chat, /id="messenger-input"/, "and the composer is still in it");

    // Beside the conversation by default. The Research view came back as the place the reader can move it
    // to (split out, or in the simple experience), so it holds a destination and never a second workbench.
    const research = /<section id="panel-research"[\s\S]*?<\/section>/.exec(page)?.[0];
    assert.ok(research, "the Research view the workbench can be moved to must exist");
    assert.match(research, /id="research-workspace"/, "and hold the place it moves into");
    assert.doesNotMatch(research, /id="research-workbench"/, "the workbench itself starts beside the chat");

    // The reader can put it away and get it back: a permanent half-screen is a half-screen somebody
    // cannot reclaim when they only want to type.
    assert.match(chat, /id="workbench-toggle"/);
    assert.match(chat, /aria-expanded="true"/);
    // And move the split, with a control that says what it is to somebody who cannot see it.
    assert.match(chat, /id="workbench-divider"/);
    assert.match(chat, /role="separator"/);
    assert.match(chat, /aria-orientation="vertical"/);
    assert.match(chat, /aria-label="Resize the workbench"/);
    assert.match(chat, /tabindex="0"/, "and reachable by keyboard, or the arrow keys are unreachable");
  });
}
