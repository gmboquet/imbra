const BEFORE = String.raw`(?<=^|[\s(\[{"“‘'«<—–:;,…，。：；、（「『《\p{Script=Han}])`;

const AFTER = String.raw`(?=$|[\s)\]}"”»>!?—–…，。：；、）」』》！？\p{Script=Han}]|[.,:;](?![\p{L}\p{N}])|['’]s?(?![\p{L}\p{N}]))`;

const LETTER = new RegExp(`${BEFORE}([B-HJ-Z])${AFTER}`, "gu");

const NUMBERED = new RegExp(String.raw`(?<![\p{L}\p{N}_.\/\\&@#-])([A-Za-z]+)[ \t ]+(\d)` + AFTER, "gu");

const NAMING_NOUNS = "well|phase|zone|unit|site|area|station|block|plate|figure|table|appendix|section|part|stage|level|line|sample|core|tank|pump|room|building|group|type|class|grade|plan|option|scenario|case|trench|borehole|hole|spring|pad|pit|lot|sector|member|bed|horizon|layer|facies|sequence|cycle|run|test|trial|team";
const LETTERED = new RegExp(String.raw`(?<![\p{L}\p{N}_.\/\\&@#-])(${NAMING_NOUNS})[ \t ]+([AI])` + AFTER, "giu");

export function shortNames(text: string, ordinary: (word: string) => boolean): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(LETTER)) names.push(match[1]!.toLowerCase());
  for (const match of text.matchAll(NUMBERED)) {
    const word = match[1]!;
    if (word.length === 1 ? !/^[B-HJ-Z]$/.test(word) : ordinary(word.toLowerCase())) continue;
    names.push(`${word.toLowerCase()}-${match[2]!}`);
  }

  for (const match of text.matchAll(LETTERED)) if (match[2] === "A" || match[2] === "I") names.push(`${match[1]!.toLowerCase()}-${match[2].toLowerCase()}`);
  return names;
}

export function writesShortName(name: string): RegExp {
  const at = name.lastIndexOf("-");
  if (at < 0) return new RegExp(`${BEFORE}${name.toUpperCase()}${AFTER}`, "u");
  const word = name.slice(0, at);

  const spelled = word.length === 1 ? word.toUpperCase() : [...word].map((letter) => `[${letter}${letter.toUpperCase()}]`).join("");
  return new RegExp(String.raw`(?<![\p{L}\p{N}_.\/\\&@#-])${spelled}[ \t ]+${/^[a-z]$/.test(name.slice(at + 1)) ? name.slice(at + 1).toUpperCase() : name.slice(at + 1)}` + AFTER, "u");
}
