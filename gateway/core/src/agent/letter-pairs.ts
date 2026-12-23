const UNSPACED_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;

export function unspacedRuns(text: string): string[] {
  return [...text.matchAll(UNSPACED_RUN)].map(([run]) => run);
}

export function letterPairs(text: string): string[] {
  const pairs: string[] = [];
  for (const run of unspacedRuns(text)) {
    const letters = [...run];
    if (letters.length === 1) {
      pairs.push(letters[0]!);
      continue;
    }
    for (let at = 0; at + 1 < letters.length; at += 1) pairs.push(letters[at]! + letters[at + 1]!);
  }
  return pairs;
}

const ASKING = new RegExp(["为什么", "有没有", "怎么样", "告诉我", "什么", "怎么", "怎样", "如何", "为何", "哪些", "哪个",
  "哪里", "哪儿", "是否", "多少", "几个", "请问", "告诉", "一下", "是谁", "谁", "吗", "呢", "吧"].join("|"), "gu");

export function withoutAsking(question: string): string {
  return question.replace(ASKING, " ");
}

export function askedPhrases(question: string): string[] {
  const phrases = new Set<string>();
  for (const run of unspacedRuns(withoutAsking(question))) {
    const letters = [...run];
    for (let from = 0; from + 3 <= letters.length; from += 1) {
      for (let to = from + 3; to <= Math.min(letters.length, from + 6); to += 1) phrases.add(letters.slice(from, to).join(""));
    }
  }
  return [...phrases];
}

export function phraseHolders<T>(
  phrases: readonly string[],
  holders: ReadonlyMap<string, readonly T[]>,
  textOf: (passage: T) => string,
  most: number,
): Map<string, T[]> {
  const saying = new Map<string, T[]>();
  for (const phrase of phrases) {
    let fewest: readonly T[] | undefined;
    for (const pair of letterPairs(phrase)) {
      const holding = holders.get(pair) ?? [];
      if (fewest === undefined || holding.length < fewest.length) fewest = holding;
    }
    if (fewest === undefined || fewest.length === 0 || fewest.length > most) continue;
    const found = fewest.filter((passage) => textOf(passage).includes(phrase));
    if (found.length > 0) saying.set(phrase, found);
  }
  return saying;
}
