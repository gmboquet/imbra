// Dependency-free TypeScript source-to-JavaScript builder.
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";

const sourceRoot = new URL("../src/", import.meta.url);
const outputRoot = new URL("../dist/", import.meta.url);

await rm(outputRoot, { recursive: true, force: true });
await mkdir(outputRoot, { recursive: true });

const names = (await readdir(sourceRoot))
  .filter((name) => name.endsWith(".ts"))
  .sort();
for (const name of names) {
  const source = await readFile(new URL(name, sourceRoot), "utf8");
  const output = stripTypeScriptTypes(source, {
    mode: "strip",
    sourceUrl: `src/${name}`,
  });
  await writeFile(
    new URL(name.replace(/\.ts$/, ".js"), outputRoot),
    `// Generated from ${name}; do not edit.\n${output}`,
  );
}
