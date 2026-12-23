export const CHARACTERS_PER_TOKEN = 4;

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARACTERS_PER_TOKEN);
}

export interface IndexedSource {
  path: string;

  characters: number;

  passages: number;

  storedCharacters: number;

  described: boolean;
}

export interface Savings {

  wholeFileTokens: number;

  retrievedTokens: number;

  ratio: number | null;
  sources: number;
  passages: number;

  describedSources: number;

  caveat: string | null;

  beyondWindow: string | null;
}

export const PASSAGES_PER_QUESTION = 3;

export const THIN_EVIDENCE = 5;

export function savingsFrom(
  sources: readonly IndexedSource[],

  contextWindow?: number,
): Savings {
  const wholeFileCharacters = sources.reduce((n, s) => n + s.characters, 0);
  const passages = sources.reduce((n, s) => n + s.passages, 0);
  const storedCharacters = sources.reduce((n, s) => n + s.storedCharacters, 0);

  const averagePassage = passages > 0 ? storedCharacters / passages : 0;
  const retrievedCharacters = averagePassage * Math.min(PASSAGES_PER_QUESTION, passages);

  const wholeFileTokens = estimateTokens("x".repeat(Math.round(wholeFileCharacters)));
  const retrievedTokens = estimateTokens("x".repeat(Math.round(retrievedCharacters)));

  const ratio =
    retrievedTokens > 0 && wholeFileTokens > 0
      ? Number((wholeFileTokens / retrievedTokens).toFixed(1))
      : null;

  let caveat: string | null = null;
  if (sources.length === 0) caveat = "nothing has been indexed, so there is nothing to compare";
  else if (sources.length < THIN_EVIDENCE) {
    caveat = `only ${count(sources.length, "source")} indexed — too few to conclude anything`;
  }

  const beyondWindow =
    contextWindow !== undefined && contextWindow > 0 && wholeFileTokens > contextWindow
      ? `The whole of it is ${wholeFileTokens.toLocaleString("en")} tokens against a ` +
        `${contextWindow.toLocaleString("en")}-token window, so handing the files over whole is not a ` +
        "dearer option but an impossible one."
      : null;

  return {
    wholeFileTokens,
    retrievedTokens,
    ratio,
    sources: sources.length,
    passages,
    describedSources: sources.filter((s) => s.described).length,
    caveat,
    beyondWindow,
  };
}

function count(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

export function renderSavings(savings: Savings): string {
  if (savings.caveat && savings.sources === 0) {
    return "No folders indexed yet, so there is no saving to measure.";
  }

  const head =
    savings.ratio === null
      ? `${count(savings.sources, "source")} indexed; not enough content to compare.`
      : `A question costs about ${savings.retrievedTokens} tokens from the store, against ` +
        `${savings.wholeFileTokens} to hand a model the same ${count(savings.sources, "file")} whole — ` +
        `roughly ${savings.ratio}× cheaper, per question.`;

  const lines = savings.caveat ? [`Provisional: ${savings.caveat}.`, head] : [head];
  if (savings.beyondWindow) lines.push(savings.beyondWindow);

  if (savings.describedSources > 0) {

    lines.push(
      `${savings.describedSources} of them needed a vision model to read, which cost local GPU time ` +
        `once and is not counted above.`,
    );
  }
  return lines.join(" ");
}
