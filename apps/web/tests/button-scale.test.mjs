import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

/*
 * Buttons measured 27, 30, 32, 33 and 34 pixels tall, each height set by the component that drew them.
 * There are two sizes now, both in controls.css, and the components that set their own no longer do.
 */
test("controls.css defines one regular and one small button height, in pixels", () => {
  const controls = css("controls.css");
  assert.match(controls, /--button-height:\s*32px/);
  assert.match(controls, /--button-height-small:\s*28px/);
  assert.match(controls, /button:where\(:not\(\[class\]\), \.primary, \.secondary\) \{\s*min-height: var\(--button-height\)/);
  assert.match(controls, /\.catalog-heading, [^{]*\.view-actions[^{]*button:not\(\.tool-button, \.icon-button\)[^{]*\{\s*min-height: var\(--button-height-small\)/);
});

/** The declarations of every rule whose selector names `context` and a button. */
function buttonRules(sheet, context) {
  return [...sheet.matchAll(/([^{}]+)\{([^}]*)\}/g)]
    .filter(([, selector]) => selector.includes(context) && /button/.test(selector))
    .map(([, selector, body]) => ({ selector: selector.trim(), body }));
}

test("no heading row, title bar, action row or composer sets a button height of its own", () => {
  const sheets = { "frame.css": css("frame.css"), "entity-editors.css": css("entity-editors.css"), "workspace-layout.css": css("workspace-layout.css"), "experience.css": css("experience.css"), "styles/library.css": css("styles/library.css") };
  const contexts = [".catalog-heading", ".view-actions", ".workspace-hub-section", ".entity-actions", ".connection-actions", ".team-people-toolbar", ".model-directory-actions", ".index-job-line", ".composer-actions", ".composer-utilities", ".messenger-composer", ".conversation-heading"];
  const literal = [];
  for (const [name, sheet] of Object.entries(sheets)) {
    for (const context of contexts) {
      for (const { selector, body } of buttonRules(sheet, context)) {
        // Phone-width touch targets are a separate, deliberate size.
        if (/min-height:\s*\d/.test(body) && !/min-height:\s*(36px|0)/.test(body)) literal.push(`${name}: ${selector}`);
      }
    }
  }
  assert.deepEqual(literal, []);
  // And the check itself finds one when it is there.
  assert.equal(buttonRules(".catalog-heading button { min-height: 26px; }", ".catalog-heading").length, 1);
});
