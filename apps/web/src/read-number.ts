/**
 * Reading numbers out of text somebody typed, without inventing any.
 *
 * `Number` answers `0` for the empty string, for whitespace, and for `null`, and `0` is finite — so
 * every guard written as `Number.isFinite(Number(text))` passes on a box nobody filled in. That
 * produced four separate wrong answers in these panels: an observation with a blank uncertainty was
 * sent as `0 ± 0` and the refusal came back labelled as a statement about the inverse problem; a
 * trailing comma in a sensitivity list added a phantom parameter; a leading space in a coordinate
 * list shifted every pair by one and drew a polygon nobody asked for; and an unparseable coordinate
 * silently became the origin.
 *
 * The distinction these keep is the one the whole workspace is built on: **blank is not zero**.
 * Nothing here substitutes a value for an absent one — a caller that wants a default has to say so
 * at the point where the default is a real choice.
 */

/**
 * A comma sitting directly between two digits, which cannot be read without guessing.
 *
 * Three readings, all of them in live use: a thousands mark (`1,000` is a thousand), a decimal mark
 * (`1,5` is one and a half across most of Europe), and a separator between two numbers. No rule
 * distinguishes them, so any of the three is refused and named rather than picked.
 *
 * An earlier pass narrowed this to the shape of a thousands group — `[1-9]\d{0,2}(,\d{3})+` — on the
 * argument that "0,0" and "1,5" are unambiguous. They are not: they are a decimal comma. And the
 * narrow rule leaked in four directions anyway, because it anchored to the end of the group: a
 * fractional tail (`3,263,027.5`), a leading plus, a four-digit group and a two-digit group all fell
 * through to the split and produced a zero nobody typed. This panel's own printed coordinates carry
 * both separators and a fractional tail, so pasting its output back in was the likeliest way to meet
 * that.
 */
const AMBIGUOUS = /\d,\d/;

/** A number, or null when the text is blank or is not one. Never a substituted zero. */
export function numberOrNull(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/**
 * The numbers in a list, and whether anything in it was not a number.
 *
 * Three ways a list of numbers goes wrong, all of them silent before this existed. A trailing or
 * leading separator used to yield an empty token that `Number` turned into a zero nobody typed; a
 * token that is not a number at all used to be dropped rather than reported, which is how
 * `porosityCutoff: 0.08` typed with a colon became "no parameters at all" and two results computed at
 * different cutoffs were declared identical; and a comma between digits used to be read as a
 * separator, so "1,000" became 1 and 0.
 *
 * Empty tokens are skipped, everything that survives trimming without parsing is named in
 * `rejected`, and the ambiguous case is refused rather than guessed at.
 */
export function numbersIn(text: string): { values: number[]; rejected: string[] } {
  const values: number[] = [];
  const rejected: string[] = [];
  /*
   * Whitespace separates groups; a comma inside a group is only a separator when it cannot be a
   * thousands mark.
   *
   * Splitting on `[,\s]+` made "1,000" into "1" and "000", so one number became two and the second
   * was a zero nobody typed — in a module whose first claim is that it never substitutes a value for
   * an absent one, and while `numberOrNull` refused the same text.
   *
   * Any comma between two digits is refused — see `AMBIGUOUS`. A pass in between tried to refuse only
   * the shape of a thousands group, on the argument that "0,0" and "1,5" are unambiguous; they are a
   * decimal comma, and anchoring to the end of the group let a fractional tail, a leading plus and
   * two- and four-digit groups through to produce a zero nobody typed.
   */
  for (const group of text.split(/\s+/)) {
    const trimmed = group.trim();
    if (trimmed === "") continue;
    if (AMBIGUOUS.test(trimmed)) { rejected.push(trimmed); continue; }
    for (const token of trimmed.split(",")) {
      const part = token.trim();
      if (part === "") continue;
      const value = Number(part);
      if (Number.isFinite(value)) values.push(value);
      else rejected.push(part);
    }
  }
  return { values, rejected };
}

/**
 * Coordinate pairs from free text, refusing a list that does not pair up.
 *
 * An odd count is a typo, not a boundary with a half point in it, and dropping the stray silently
 * produces a shape one vertex short of the one on screen.
 */
export function pairsIn(text: string): { points: { x: number; y: number }[]; problem: string | null } {
  const { values, rejected } = numbersIn(text);
  if (rejected.length > 0) {
    // A rejected token with a comma between its digits was refused for being ambiguous rather than
    // for being unreadable, and saying which is the difference between a fixable message and a rude one.
    const ambiguous = rejected.filter((r) => AMBIGUOUS.test(r));
    return {
      points: [],
      problem: `${rejected.slice(0, 3).map((r) => `"${r}"`).join(", ")}` +
        `${rejected.length > 3 ? ` and ${rejected.length - 3} more` : ""} ` +
        (ambiguous.length > 0
          /*
           * One instruction, and not the one that made it worse.
           *
           * This used to offer "put a space after each comma", which turns "1,000" into "1, 000" —
           * read as one and zero. Following the advice produced the phantom value the refusal exists
           * to prevent, and the panel then accepted the result without complaint.
           */
          ? "put a comma straight between two digits, which could be a thousands mark, a decimal " +
            "comma or a separator between two numbers — nothing can tell which. Write the numbers " +
            "without separators, using spaces between them: 1000 2000."
          : `${rejected.length === 1 ? "is not a number" : "are not numbers"}. Write the boundary as x, y pairs.`),
    };
  }
  if (values.length % 2 !== 0) {
    return {
      points: [],
      problem: `${values.length} numbers is an odd count, so the last one has no pair. A boundary is ` +
        "x, y pairs; dropping the stray would draw a shape one corner short of what you typed.",
    };
  }
  const points: { x: number; y: number }[] = [];
  for (let i = 0; i + 1 < values.length; i += 2) points.push({ x: values[i]!, y: values[i + 1]! });
  return { points, problem: null };
}

/**
 * `name=value` pairs, reporting what could not be read rather than dropping it.
 *
 * Returning only what parsed made two results computed under different parameters compare as
 * identical: both sides sent `{}` and the comparison found nothing to differ over, so the panel
 * built to catch exactly that case reported them comparable.
 */
export function settingsIn(text: string): { values: Record<string, number>; rejected: string[] } {
  /*
   * `Object.create(null)`, because a parameter called `__proto__` is a name like any other.
   *
   * On a plain object `values["__proto__"] = 1` reaches `Object.prototype`'s setter, which ignores a
   * non-object, so the key never lands — and `hasOwnProperty` then reports it absent, so the
   * duplicate guard passed too. The value vanished with nothing in `rejected`: the exact silent drop
   * this function exists to prevent.
   */
  const values: Record<string, number> = Object.create(null) as Record<string, number>;
  const rejected: string[] = [];
  /*
   * Split on the commas that separate settings, never on one sitting between two digits.
   *
   * An unconditional split turned "cut=1,000" into "cut=1" and "000" — a value a thousand times too
   * small beside a stray — and refusing the whole text instead reported fragments: `cut=0,08` came
   * back as `["cut=0", "08"]`, which says three untrue things at once. "cut=0" is written name=value,
   * the text the reader typed never appears, and a valid parameter beside it gets named as
   * unreadable. Keeping the ambiguous group whole lets `numberOrNull` refuse it under the name it was
   * typed with, which is the same answer `numbersIn` gives for the same text.
   */
  for (const part of text.split(/(?<!\d),|,(?!\d)/)) {
    const trimmed = part.trim();
    if (trimmed === "") continue;
    const at = trimmed.indexOf("=");
    if (at <= 0) { rejected.push(trimmed); continue; }
    const name = trimmed.slice(0, at).trim();
    const value = numberOrNull(trimmed.slice(at + 1));
    if (name === "" || value === null) { rejected.push(trimmed); continue; }
    /*
     * A name given twice is refused, not resolved by taking the last one.
     *
     * "cut=0.08, cut=0.10" kept 0.10 and discarded 0.08 in silence — so in the comparability panel,
     * whose entire purpose is catching a parameter difference, a reader could type both values and be
     * told the two results used the same parameters.
     */
    if (Object.prototype.hasOwnProperty.call(values, name)) { rejected.push(trimmed); continue; }
    values[name] = value;
  }
  return { values, rejected };
}
