export interface Grounding {
  quotes: { found: number; missing: string[] };
  numbers: { found: number; missing: string[] };
}

const NUMBER = /(?<![\w.,])[-−]?\d[\d,]*(?:\.\d+)?%?(?![\w])/g;

const QUOTED = /["“]([^"”\n]{4,300})["”]/g;

export function canonicalNumber(written: string): string | null {
  let token = written.replace(/[−]/g, "-").replace(/%$/, "").replace(/\.$/, "");
  if (/^-?\d+,\d{1,2}$/.test(token)) token = token.replace(",", ".");
  else if (/^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(token)) token = token.replace(/,/g, "");
  if (!/^-?\d+(?:\.\d+)?$/.test(token)) return null;
  const value = Number(token);
  return Number.isFinite(value) ? String(value) : null;
}

function numbersIn(text: string, forChecking: boolean): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(NUMBER)) {
    const written = match[0].replace(/,+$/, "");
    const digits = written.replace(/\D/g, "").length;
    if (forChecking && digits < 2 && !written.includes(".")) continue;
    const canonical = canonicalNumber(written);
    if (canonical !== null) found.push(canonical);

    if (!forChecking && written.includes(",")) {
      const cells = written.replace(/%$/, "").split(",").filter((cell) => cell !== "");
      for (const cell of cells) {
        const one = canonicalNumber(cell);
        if (one !== null) found.push(one);
      }
      for (let i = 0; i + 1 < cells.length; i += 1) {
        const pair = canonicalNumber(`${cells[i]},${cells[i + 1]}`);
        if (pair !== null) found.push(pair);
      }
    }
  }
  return found;
}

function plain(text: string): string {
  return text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[‐‑‒–—−]/g, "-")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function groundingOf(text: string, read: readonly string[]): Grounding | null {

  const material = plain(read.join("\n").replace(/^ *\d+\t/gm, ""));
  const squashed = material.replace(/\s+/g, "");
  const holds = (part: string): boolean => {

    const quote = plain(part).replace(/[.,;:!?]+$/, "").trim();
    return quote.length > 0 && (material.includes(quote) || squashed.includes(quote.replace(/\s+/g, "")));
  };
  const known = new Set(numbersIn(read.join("\n"), false));
  const quotes = [...new Set([...text.matchAll(QUOTED)].map((match) => match[1]!.trim()).filter((quote) => quote !== ""))];
  const numbers = [...new Set(numbersIn(text.replace(QUOTED, " "), true))];
  if (quotes.length === 0 && numbers.length === 0) return null;

  const missingQuotes = quotes.filter((quote) => {
    const parts = quote.split(/\s*(?:\.{3}|…)\s*/).filter((part) => part.replace(/[\s.,;:]/g, "").length >= 3);
    return parts.length === 0 || !parts.every(holds);
  });
  const missingNumbers = numbers.filter((number) => !known.has(number));
  return {
    quotes: { found: quotes.length - missingQuotes.length, missing: missingQuotes },
    numbers: { found: numbers.length - missingNumbers.length, missing: missingNumbers },
  };
}

const counted = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function groundingLine(g: Grounding): string {
  const checked = [
    g.quotes.found + g.quotes.missing.length > 0 ? counted(g.quotes.found + g.quotes.missing.length, "quote", "quotes") : "",
    g.numbers.found + g.numbers.missing.length > 0 ? counted(g.numbers.found + g.numbers.missing.length, "number", "numbers") : "",
  ].filter(Boolean).join(" and ");
  if (g.quotes.missing.length === 0 && g.numbers.missing.length === 0) {
    return `READ-CHECKED: its ${checked} are in what it read. That is presence, not placement; nothing else was verified.`;
  }
  const missing = [
    ...g.quotes.missing.slice(0, 5).map((quote) => `"${quote.length > 80 ? `${quote.slice(0, 79)}…` : quote}"`),
    ...(g.numbers.missing.length > 0 ? [`the number${g.numbers.missing.length === 1 ? "" : "s"} ${g.numbers.missing.slice(0, 8).join(", ")}`] : []),
  ].join("; ");
  return `NOT IN WHAT IT READ: ${missing}. Of its ${checked}, these appear in none of the material its tools returned; ` +
    "treat them as the delegate's own words, not the material's.";
}
