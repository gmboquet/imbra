/** Resolve the browser dependencies of one entry point, without walking the development tree. */
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import ts from "typescript";

function read(path) {
  if (realpathSync(path) !== path || !lstatSync(path).isFile()) throw new Error("Expected a regular file: " + path);
  return readFileSync(path);
}

const common = /^(?:dist\/(?:src|vendor\/(?:localization|client-contracts|three))\/[\w./-]+\.js|(?:styles\/)?[\w-]+\.css|brand\/[\w-]+\.png|site\.webmanifest|dist\/vendor\/three\/LICENSE)$/;
const referenceGateway = "dist/mocks/reference-gateway.js";

export function collectWebAssets(directory, mode) {
  if (!["production", "demo"].includes(mode)) throw new Error("Unknown web entry point");
  const demo = mode === "demo";
  const root = realpathSync(directory);
  const web = join(root, "apps/web");
  const page = read(join(web, demo ? "index.html" : "production.html"));
  const html = page.toString();
  const assets = new Map([["index.html", page]]);
  for (const name of ["LICENSE", "THIRD-PARTY-NOTICES.md"]) assets.set(name, read(join(root, name)));
  if (demo) {
    if (!html.includes('data-imbra-entry="demo"') || /data-imbra-entry="production"|name="imbra-gateway"/.test(html)) {
      throw new Error("Expected the reference gateway in index.html.");
    }
    for (const name of ["404.html", "robots.txt"]) assets.set(name, read(join(web, name)));
  } else {
    const shell = JSON.parse(read(join(root, "apps/desktop/shell-manifest.json")));
    const gateway = html.match(/<meta name="imbra-gateway" content="([^"]+)"/)?.[1];
    if (!gateway || !shell.content.allowed_gateway_origins.includes(new URL(gateway).origin) ||
        !html.includes('data-imbra-entry="production"') || html.includes('data-imbra-entry="demo"')) {
      throw new Error("Expected the production document with an allowed gateway.");
    }
    assets.set("production.html", page);
  }

  const { imports } = JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)?.[1] ?? "{}");
  if (!imports) throw new Error("Missing import map.");
  const opposite = demo ? "dist/src/main.js" : "dist/src/demo.js";


  function include(from, specifier) {
    if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
      const prefix = Object.keys(imports).find(name =>
        name === specifier || (name.endsWith("/") && specifier.startsWith(name)));
      if (!prefix || !imports[prefix].startsWith("./")) throw new Error("Unresolved import " + specifier + " in " + from);
      return include("index.html", imports[prefix] + specifier.slice(prefix.length));
    }
    const file = posix.join(posix.dirname(from), specifier);
    // boot.js imports just one branch according to the verified entry point.
    if (from === "dist/src/boot.js" && file === opposite) return;
    if (assets.has(file)) return;
    if (file === opposite || !(common.test(file) || (demo && file === referenceGateway))) {
      throw new Error("Unexpected " + mode + " dependency " + file + " in " + from);
    }
    const content = read(join(web, file));
    assets.set(file, content);
    if (file === "dist/vendor/three/three.module.js") include(file, "./LICENSE");
    if (file.endsWith(".js")) {
      for (const { fileName } of ts.preProcessFile(content.toString()).importedFiles) include(file, fileName);
    } else if (file.endsWith(".css")) {
      for (const [, dependency] of content.toString().matchAll(/(?:@import\s+|url\()["'](\.[^"']+)["']/g)) include(file, dependency);
    } else if (file === "site.webmanifest") {
      for (const { src } of JSON.parse(content).icons) include(file, src);
    }
  }

  for (const name of demo ? ["index.html", "404.html"] : ["index.html"]) {
    for (const [, ref] of assets.get(name).toString().matchAll(/(?:src|href)="(\.\/[^"]+)"/g)) include(name, ref);
  }
  // Locale imports and the reference gateway's fetches are resolved at runtime.
  const locales = JSON.parse(read(join(root, "apps/localization/locales.json")));
  for (const code of [...locales.locales.map(locale => locale.code), "qps-ploc"]) {
    include("index.html", "@imbra/localization/messages/" + code + ".js");
  }
  const required = demo ? ["dist/src/demo.js", referenceGateway] : ["dist/src/main.js", "dist/src/http-gateway.js"];
  for (const file of ["dist/src/boot.js", "styles.css", ...required]) {
    if (!assets.has(file)) throw new Error("Missing " + mode + " dependency " + file);
  }

  if (demo) {
    for (const name of ["application-workbench.valid.json", "research-run.reference.json", "well-logs.reference.json"]) {
      const file = "dist/vendor/reference-fixtures/" + name;
      const content = read(join(web, file));
      if (!content.equals(read(join(root, "apps/reference-fixtures", name)))) throw new Error("Stale demo fixture " + name);
      assets.set(file, content);
    }
    for (const [, path] of assets.get("dist/src/demo.js").toString().matchAll(/["']\.\/([^"']+\.(?:html|json))["']/g)) {
      if (!assets.has(path)) throw new Error("The demo refers to a file it does not ship: " + path);
    }
  }
  return assets;
}

export function stageWebAssets(directory, mode, checkOnly = false) {
  const root = realpathSync(directory);
  const assets = collectWebAssets(root, mode);
  if (!checkOnly) {
    const out = join(root, mode === "demo" ? "site" : "apps/desktop/dist/production");
    // Never delete through a link in a build output path.
    mkdirSync(dirname(out), { recursive: true });
    if (realpathSync(dirname(out)) !== dirname(out) || (existsSync(out) && !lstatSync(out).isDirectory())) {
      throw new Error("Unexpected output directory: " + out);
    }
    rmSync(out, { recursive: true, force: true });
    for (const [file, content] of assets) {
      mkdirSync(join(out, posix.dirname(file)), { recursive: true });
      writeFileSync(join(out, file), content);
    }
  }
  return assets.size;
}
