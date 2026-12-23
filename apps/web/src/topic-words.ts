/** Label groups by the words their members share that distinguish them from other groups. */

/** Words that name no subject whatever group they turn up in. */
const COMMON = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "has", "have", "had", "not", "but", "its",
  "into", "than", "then", "there", "their", "they", "them", "these", "those", "what", "when", "where", "which", "who",
  "why", "how", "will", "would", "can", "could", "should", "may", "might", "also", "just", "about", "over", "under",
  "each", "all", "any", "some", "more", "most", "other", "such", "only", "own", "same", "both", "one", "two", "three",
  "list", "keys", "text", "file", "files", "line", "lines", "row", "rows", "column", "columns", "table", "value", "values",
  "object", "objects", "item", "items", "page", "pages", "part", "read", "said", "says", "like", "use", "used", "using",
  // Words of time and of telling, which every group has some of: "became · dde · geoscience" led one heading.
  "became", "become", "current", "currently", "accessed", "based", "include", "includes", "including", "shows", "shown",
  "made", "make", "new", "first", "last", "next", "well", "very", "much", "many", "here", "now", "then", "still", "even",
  "january", "february", "march", "april", "june", "july", "august", "september", "october", "november", "december",
  // No Chinese ones: text in Chinese is written only in the catalogue here (marker-catalogue.test.mjs).
]);

/** The words of a text a heading could use: three letters or more, or a run of Chinese characters, lower-cased. */
function wordsOf(text: string): Set<string> {
  const found = new Set<string>();
  for (const match of text.toLowerCase().matchAll(/[\p{Script=Han}]{2,6}|[\p{L}][\p{L}\p{N}_-]{2,}/gu)) {
    const word = match[0].replace(/[-_]+$/, "");
    // Not identifiers: a colour's hex, a placeholder's number ("a5a5a5", "p10", "accent1") names nothing.
    if (word.length >= 2 && !COMMON.has(word) && !/\d/.test(word)) found.add(word);
  }
  return found;
}

/**
 * Up to `most` words for each group, from its examples' texts, best first: used by more of the group's
 * examples, and by fewer of the other groups. Empty for a group whose examples share no word at least two
 * of them use, which is said by showing its first example instead.
 */
export function topicWords(groups: ReadonlyArray<readonly string[]>, most = 3): string[][] {
  const perGroup = groups.map((texts) => texts.map(wordsOf));
  const groupsUsing = new Map<string, number>();
  for (const members of perGroup) {
    const used = new Set(members.flatMap((words) => [...words]));
    for (const word of used) groupsUsing.set(word, (groupsUsing.get(word) ?? 0) + 1);
  }
  return perGroup.map((members) => {
    const inMembers = new Map<string, number>();
    for (const words of members) for (const word of words) inMembers.set(word, (inMembers.get(word) ?? 0) + 1);
    const scored = [...inMembers]
      .filter(([, count]) => count >= 2)
      .map(([word, count]) => ({ word, score: count * Math.log((groups.length + 1) / (groupsUsing.get(word) ?? 1)) }))
      .filter((entry) => entry.score > 0)
      // On a tie the longer word, which is the more particular one.
      .sort((a, b) => b.score - a.score || b.word.length - a.word.length || a.word.localeCompare(b.word));
    return scored.slice(0, most).map((entry) => entry.word);
  });
}
