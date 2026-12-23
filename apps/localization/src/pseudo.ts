import { parseMessage, printMessage, type Part } from "./message-format.js";

/**
 * A fake language that makes text still in the code impossible to miss.
 *
 * Every message comes out accented, about a third longer, and bracketed: "Add folder" becomes
 * "⟦Àðð ƒöļðéŕ ~~~⟧". Run the interface in it and anything that is plain English was never read from
 * a resource, anything cut off at a bracket will be cut off in German, and anything that loses its
 * bracket was assembled from fragments a translator cannot reorder. Arguments and plural syntax are left
 * intact, so the output is a message every test can still parse.
 *
 * Never offered in the picker; it is reached with `?locale=qps-ploc`.
 */
export const PSEUDO_LOCALE = "qps-ploc";

const ACCENTED: Readonly<Record<string, string>> = {
  a: "à", b: "ƀ", c: "ç", d: "ð", e: "é", f: "ƒ", g: "ĝ", h: "ĥ", i: "î", j: "ĵ", k: "ķ", l: "ļ", m: "ɱ",
  n: "ñ", o: "ö", p: "þ", q: "ǫ", r: "ŕ", s: "š", t: "ţ", u: "û", v: "ṽ", w: "ŵ", x: "ẋ", y: "ý", z: "ž",
  A: "À", B: "Ɓ", C: "Ç", D: "Ð", E: "É", F: "Ƒ", G: "Ĝ", H: "Ĥ", I: "Î", J: "Ĵ", K: "Ķ", L: "Ļ", M: "Ṁ",
  N: "Ñ", O: "Ö", P: "Þ", Q: "Ǫ", R: "Ŕ", S: "Š", T: "Ţ", U: "Û", V: "Ṽ", W: "Ŵ", X: "Ẋ", Y: "Ý", Z: "Ž",
};

export const PSEUDO_OPEN = "⟦";
export const PSEUDO_CLOSE = "⟧";

function accent(parts: readonly Part[]): Part[] {
  return parts.map((part) => {
    if (part.kind === "text") return { kind: "text", text: part.text.replace(/[A-Za-z]/g, (char) => ACCENTED[char] ?? char) };
    if (part.kind === "plural" || part.kind === "select") {
      const options: Record<string, readonly Part[]> = {};
      for (const [key, option] of Object.entries(part.options)) options[key] = accent(option);
      return { ...part, options };
    }
    return part;
  });
}

export function pseudoLocalize(message: string): string {
  const parts = parseMessage(message);
  const letters = message.replace(/\{[^}]*\}/g, "").replace(/[^A-Za-z]/g, "").length;
  const padding = letters === 0 ? "" : ` ${"~".repeat(Math.max(1, Math.ceil(letters * 0.3)))}`;
  return `${PSEUDO_OPEN}${printMessage(accent(parts))}${padding}${PSEUDO_CLOSE}`;
}
