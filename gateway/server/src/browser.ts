import { lstatSync, readFileSync, readdirSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const types = new Map(Object.entries({
  ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript",
  ".json": "application/json", ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".wasm": "application/wasm",
}));

// Serve only the packaged browser assets. Never resolve a request against the workspace.
export function browserAssets() {
  const assets = new Map<string, Buffer>();
  const root = fileURLToPath(new URL("../../../apps/desktop/dist/production/", import.meta.url));
  for (const name of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    const path = join(root, name);
    const info = lstatSync(path);
    if (info.isSymbolicLink()) throw Error("Unexpected symlink in the packaged browser");
    if (info.isFile() && types.has(extname(name))) assets.set("/" + name.replaceAll("\\", "/"), readFileSync(path));
  }
  if (!assets.has("/index.html")) throw Error("Build the browser with npm run package:web");
  return (req: IncomingMessage, res: ServerResponse, protocol: string): boolean => {
    if (req.method !== "GET" && req.method !== "HEAD") return false;
    const target = req.url?.split("?")[0];
    const path = target === "/" ? "/index.html" : target ?? "";
    const source = assets.get(path);
    if (!source) return false;
    const data = path.endsWith(".html")
      ? Buffer.from(source.toString("utf8")
          .replace('<meta name="imbra-workspace-session" content="/__imbra/workspace/">', "")
          .replace('name="imbra-gateway" content="http://127.0.0.1:8732/"',
          'name="imbra-gateway" content="' + protocol + '://' + req.headers.host + '/"'))
      : source;
    res.writeHead(200, { "Content-Type": types.get(extname(path))!, "Content-Length": data.length,
      "Cache-Control": "no-store", "X-Frame-Options": "DENY", "Content-Security-Policy": "frame-ancestors 'none'; base-uri 'none'; object-src 'none'" });
    res.end(req.method === "HEAD" ? undefined : data);
    return true;
  };
}
