/**
 * Mathematics a model wrote as LaTeX, said as readable text.
 *
 * Local models write their numbers the way their training marked answers: a comparison's reply read
 * "Flow at K-7 on 12 August: \(\boxed{2.4 \text{ litres per second}}\)", backslashes and all
 * (2026-09-30). Nothing here typesets: inside `\( … \)`, `\[ … \]` and `$$ … $$` the common commands
 * become their characters -- \times ×, \approx ≈, \frac{a}{b} a/b, x^{2} x² -- and the rest of their
 * markup goes. Code, fenced or inline, is left exactly as written, and a lone `$` is money, not math.
 */

const SYMBOLS: Record<string, string> = {
  times: "×", cdot: "·", div: "÷", pm: "±", mp: "∓", approx: "≈", sim: "~", simeq: "≃", equiv: "≡", neq: "≠", ne: "≠",
  leq: "≤", le: "≤", geq: "≥", ge: "≥", ll: "≪", gg: "≫", to: "→", rightarrow: "→", leftarrow: "←", Rightarrow: "⇒",
  infty: "∞", degree: "°", circ: "°", partial: "∂", nabla: "∇", sum: "Σ", prod: "Π", int: "∫", propto: "∝",
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε", theta: "θ", lambda: "λ", mu: "µ",
  nu: "ν", pi: "π", rho: "ρ", sigma: "σ", tau: "τ", phi: "φ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Delta: "Δ", Gamma: "Γ", Theta: "Θ", Lambda: "Λ", Sigma: "Σ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
  percent: "%", ldots: "…", dots: "…", cdots: "…", quad: " ", qquad: " ",
};
/** Commands whose argument is simply their text. */
const WRAPPERS = new Set(["boxed", "text", "textrm", "textbf", "textit", "mathrm", "mathbf", "mathit", "operatorname", "mbox", "emph", "unit", "mathsf"]);
const SUPERSCRIPT: Record<string, string> = { "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹", "-": "⁻", "+": "⁺" };

/** The text inside the braces that open at `from`, and where they close; null when they do not. */
function braced(text: string, from: number): { inner: string; end: number } | null {
  if (text[from] !== "{") return null;
  let depth = 0;
  for (let i = from; i < text.length; i += 1) {
    if (text[i] === "\\") { i += 1; continue; }
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}" && --depth === 0) return { inner: text.slice(from + 1, i), end: i + 1 };
  }
  return null;
}

/** The fraction commands, all said a/b: `\tfrac` and `\dfrac` are `\frac` set smaller or larger. */
const FRACTIONS = new Set(["frac", "tfrac", "dfrac", "cfrac"]);

/**
 * One math span's markup as text.
 *
 * Trimmed only as a whole: a part inside it keeps the spaces it was written with, or "2.55\text{ km}"
 * came out "2.55km" (2026-09-30).
 */
function spoken(math: string, whole = true): string {
  let out = "";
  for (let i = 0; i < math.length; ) {
    const char = math[i]!;
    if (char === "\\") {
      const name = /^[A-Za-z]+/.exec(math.slice(i + 1))?.[0];
      if (!name) {
        // "\," "\;" "\ " are spaces; "\%" "\{" and the like are the character.
        const next = math[i + 1] ?? "";
        out += /[,;: !]/.test(next) ? " " : next;
        i += 2;
        continue;
      }
      i += 1 + name.length;
      if (name === "left" || name === "right") continue;
      const first = braced(math, i);
      if (WRAPPERS.has(name) && first) { out += spoken(first.inner, false); i = first.end; continue; }
      /*
       * Every fraction, not only \frac: "\tfrac{1}{2}\,t" was said "12 t" and "\tfrac{2.001}{2}" "2.0012",
       * which reads as a wrong sum rather than as a fraction (2026-09-30).
       */
      if (FRACTIONS.has(name) && first) {
        const second = braced(math, first.end);
        if (second) {
          const [top, bottom] = [spoken(first.inner), spoken(second.inner)];
          const group = (part: string): string => (/^[\w.,µ°%²³]+$/u.test(part) ? part : `(${part})`);
          out += `${group(top)}/${group(bottom)}`;
          i = second.end;
          continue;
        }
      }
      if (name === "sqrt" && first) { out += `√(${spoken(first.inner)})`; i = first.end; continue; }
      out += SYMBOLS[name] ?? "";
      // A space after a letter's name only ends the name: "\Delta z" is Δz, while "\approx 3" keeps its space.
      if (math[i] === " " && /^[\p{Script=Greek}µ∂∇]$/u.test(SYMBOLS[name] ?? "") && /[A-Za-z0-9]/.test(math[i + 1] ?? "")) i += 1;
      continue;
    }
    if (char === "^") {
      const group = braced(math, i + 1);
      const raw = group ? spoken(group.inner, false) : math[i + 1] ?? "";
      const raised = [...raw].every((c) => SUPERSCRIPT[c]) ? [...raw].map((c) => SUPERSCRIPT[c]).join("") : raw === "°" || raw === "\\circ" ? "°" : `^${raw}`;
      out += raised;
      i = group ? group.end : i + 2;
      continue;
    }
    if (char === "_") {
      const group = braced(math, i + 1);
      out += group ? spoken(group.inner, false) : math[i + 1] ?? "";
      i = group ? group.end : i + 2;
      continue;
    }
    if (char === "{" || char === "}") { i += 1; continue; }
    out += char;
    i += 1;
  }
  if (!whole) return out.replace(/[ \t]{2,}/g, " ");
  // An operator between two terms has a space on each side, however the model spaced its markup:
  // "t\cdot V" and "\tfrac{2.001}{2}\times 2553" were "t· V" and "2.001/2× 2553".
  return out.replace(/[ \t]*([×·÷±∓≈≃≡≠≤≥≪≫→⇒∝])[ \t]*/g, " $1 ").replace(/[ \t]{2,}/g, " ").trim();
}

/** Math spans outside code: `\( … \)`, `\[ … \]`, `$$ … $$`. */
const SPAN = /\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]|\$\$([\s\S]+?)\$\$/g;
/** Code as markdown writes it, which is kept as it is. */
const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]+`/g;

export function plainMath(text: string): string {
  if (!/\\\(|\\\[|\$\$/.test(text)) return text;
  let out = "";
  let at = 0;
  for (const code of text.matchAll(CODE)) {
    out += text.slice(at, code.index).replace(SPAN, (_whole, a, b, c) => spoken(String(a ?? b ?? c)));
    out += code[0];
    at = code.index! + code[0].length;
  }
  return out + text.slice(at).replace(SPAN, (_whole, a, b, c) => spoken(String(a ?? b ?? c)));
}
