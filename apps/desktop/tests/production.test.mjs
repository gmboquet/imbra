import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { stageProduction } from "../packaging/stage.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "imbra-desktop-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of ["LICENSE", "THIRD-PARTY-NOTICES.md"]) writeFileSync(join(root, name), name);
  const write = (name, text) => {
    const file = join(root, "apps", name);
    mkdirSync(dirname(file), {recursive:true});
    writeFileSync(file, text);
  };
  write("desktop/shell-manifest.json", JSON.stringify({content:{allowed_gateway_origins:["http://127.0.0.1:8732"]}}));
  write("localization/locales.json", JSON.stringify({locales:[{code:"en"}]}));
  const html = `<meta name="imbra-gateway" content="http://127.0.0.1:8732/">
    <link rel="stylesheet" href="./styles.css">
    <script type="importmap">{"imports":{"@imbra/localization/messages/":"./dist/vendor/localization/messages/"}}</script>
    <script type="module" src="./dist/src/boot.js" data-imbra-entry="production"></script>`;
  write("web/production.html", html);
  write("web/dist/src/boot.js", 'if (production) import("./main.js"); else import("./demo.js");');
  write("web/dist/src/main.js", 'import "./http-gateway.js"');
  write("web/dist/src/http-gateway.js", "export {};");
  write("web/dist/src/demo.js", "throw Error('wrong host');");
  write("web/dist/vendor/localization/messages/en.js", "export default {};");
  write("web/dist/vendor/localization/messages/qps-ploc.js", "export default {};");
  write("web/dist/vendor/reference-fixtures/example.json", "{}");
  write("web/styles.css", '@import url("./styles/base.css");');
  write("web/styles/base.css", "body {}");
  write("desktop/dist/production/stale.js", "throw Error('stale');");
  return { root, write, html, out: join(root, "apps/desktop/dist/production") };
}

test("staging admits the production graph without demos, fixtures or stale output", t => {
  const {root, html, out} = fixture(t);
  stageProduction(root);
  for (const name of ["index.html", "production.html"]) assert.equal(readFileSync(join(out, name), "utf8"), html);
  for (const name of ["dist/src/http-gateway.js", "styles/base.css", "dist/vendor/localization/messages/en.js"]) {
    assert.ok(existsSync(join(out, name)), name);
  }
  for (const name of ["dist/src/demo.js", "dist/vendor/reference-fixtures", "stale.js"]) {
    assert.ok(!existsSync(join(out, name)), name);
  }
});

test("staging refuses a demo host, a missing lazy dependency and an import outside web", t => {
  const {root, html, write} = fixture(t);
  write("web/production.html", html.replace('entry="production"', 'entry="demo"'));
  assert.throws(() => stageProduction(root), /production document/);
  write("web/production.html", html);
  write("web/dist/src/main.js", 'import "./http-gateway.js"; import("../vendor/three/three.module.js")');
  assert.throws(() => stageProduction(root), /vendor\/three/);
  write("web/dist/vendor/three/three.module.js", "export {};");
  assert.throws(() => stageProduction(root), /LICENSE/);
  write("web/dist/vendor/three/LICENSE", "Example license");
  stageProduction(root);
  for (const name of ["LICENSE", "THIRD-PARTY-NOTICES.md", "dist/vendor/three/LICENSE"]) {
    assert.ok(existsSync(join(root, "apps/desktop/dist/production", name)), name);
  }
  write("web/dist/src/main.js", 'import "../../../secret.js";');
  assert.throws(() => stageProduction(root), /Unexpected production dependency/);
});
