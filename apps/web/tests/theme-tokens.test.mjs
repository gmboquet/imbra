import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/*
 * The theme a reader chooses, against the one their operating system has.
 *
 * Settings → Theme stamps `data-workspace-theme` on the root. The chosen palettes lived in
 * workspace-layout.css and covered the surfaces but not `--on-accent`, the shadows or the focus ring,
 * which only the operating system's dark block set. Measured in the running app: Dark on a light
 * machine drew the Send button's white ink on the light accent at 1.95:1, and Light on a dark machine
 * drew dark ink on the dark accent at 3.6:1. The waveform and support palettes keyed their explicit
 * blocks on `data-theme`, which nothing sets, so neither choice ever reached them.
 *
 * There is no CSS engine here, so this reads the stylesheets the way the cascade would use them. It
 * cannot see a rule another file adds; what it holds is the shape that broke.
 */

/**
 * A stylesheet as the cascade reads it. styles.css is a list of imports, one file per part of the
 * interface, so each `./styles/` import is replaced by the part it names, in place.
 */
const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/@import url\("\.\/(styles\/[\w-]+\.css)"\);/g, (_, part) => read(part));
const styles = read("styles.css");
const layout = read("workspace-layout.css");

/** Top-level rules, with the rules inside each `@media` flattened out and tagged with it. */
function rules(css, media = null) {
  const out = [];
  let at = 0;
  while (at < css.length) {
    const open = css.indexOf("{", at);
    if (open < 0) break;
    // After the last statement, so an `@import` ahead of the first rule is not read as its selector.
    const selector = css.slice(at, open).split(";").pop().trim();
    let depth = 1;
    let close = open + 1;
    for (; close < css.length && depth > 0; close += 1) {
      if (css[close] === "{") depth += 1;
      else if (css[close] === "}") depth -= 1;
    }
    const body = css.slice(open + 1, close - 1);
    if (selector.startsWith("@media")) out.push(...rules(body, selector));
    else out.push({ media, selector, body });
    at = close;
  }
  return out;
}

function tokens(body) {
  const found = new Map();
  for (const match of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) found.set(match[1], match[2].trim());
  return found;
}

const all = [...rules(styles), ...rules(layout)];
const osDark = all.filter((rule) => rule.media?.includes("prefers-color-scheme: dark"));
const chosen = (theme) => all.filter((rule) => rule.media === null && rule.selector.includes(`[data-workspace-theme="${theme}"]`));
const merged = (list) => list.reduce((map, rule) => new Map([...map, ...tokens(rule.body)]), new Map());

test("every colour the operating system's dark block sets, a chosen Dark sets too", () => {
  assert.ok(osDark.length > 0, "no dark block was found; this test has lost what it reads");
  const needed = merged(osDark);
  const given = merged(chosen("dark"));
  const missing = [...needed.keys()].filter((token) => !given.has(token));
  assert.deepEqual(missing, [], "a reader who chose Dark on a light machine gets the light value of these");
});

test("the operating system's dark block does not reach a reader who chose Light", () => {
  for (const rule of osDark) {
    assert.match(rule.selector, /:not\(\[data-workspace-theme="light"\]\)/,
      `"${rule.selector}" applies dark values over an explicit Light`);
    // And no stronger than the chosen palettes, which load later and must still win for Dark.
    assert.doesNotMatch(rule.selector, /^:root/, `"${rule.selector}" outranks the chosen Dark palette`);
  }
});

test("no theme rule keys on an attribute nothing sets", () => {
  const sources = [styles, layout];
  for (const css of sources) {
    assert.doesNotMatch(css, /\[data-theme=/, "a rule keyed on data-theme, which the application never sets");
  }
  const setter = readFileSync(new URL("../src/workspace-layout.ts", import.meta.url), "utf8");
  assert.match(setter, /dataset\["workspaceTheme"\] = settings\.theme/, "the attribute this test assumes is set has moved");
});

/* Relative luminance and contrast, per WCAG 2.x. */
const channel = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const luminance = (hex) => {
  const n = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16));
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test("text on the accent is readable in each way the theme can land", () => {
  const base = merged(all.filter((rule) => rule.media === null && rule.selector === ":root"));
  const dark = merged(osDark);
  const light = merged(chosen("light"));
  const darkChosen = merged(chosen("dark"));
  const cases = {
    "Follow system, light machine": base,
    "Follow system, dark machine": new Map([...base, ...dark]),
    // A chosen Light ignores the dark block on any machine, so both machines land here.
    "Light": new Map([...base, ...light]),
    // A chosen Dark on a light machine: the dark block never ran.
    "Dark, light machine": new Map([...base, ...darkChosen]),
    // On a dark machine the dark block runs too, and the chosen palette, loading later, wins the tie.
    "Dark, dark machine": new Map([...base, ...dark, ...darkChosen]),
  };
  for (const [name, palette] of Object.entries(cases)) {
    const ink = palette.get("--on-accent");
    const accent = palette.get("--accent");
    assert.ok(ink && accent, `${name}: no accent or ink`);
    const ratio = contrast(ink, accent);
    assert.ok(ratio >= 4.5, `${name}: ${ink} on ${accent} is ${ratio.toFixed(2)}:1`);
  }
});
