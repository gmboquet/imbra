/**
 * Commands typed into the composer, which do something to the workspace rather than ask it something.
 *
 * `/goal map the Penobscot channel` sets what this workspace is for. It is not a question, so it must
 * not become one: a message costs a model, a round trip and a place in the transcript, and none of the
 * three belongs to "remember this".
 *
 * **Only the commands this app knows are intercepted.** A message beginning with a slash is usually a
 * path — "/Users/example/survey is missing a header" — and swallowing it, or answering it with "unknown
 * command", would make the composer refuse ordinary sentences. Anything unrecognised falls straight
 * through as the message it is.
 */

export type ChatCommand =
  | { kind: "goal.set"; text: string }
  | { kind: "goal.clear" }
  | { kind: "goal.show" };

/** Every command, for the help line and for the completion list. */
export const CHAT_COMMANDS: ReadonlyArray<{ name: string; argument: string; summary: string }> = [
  { name: "/goal", argument: "<what this workspace is for>", summary: "Set the standing goal every run is told." },
  { name: "/goal", argument: "", summary: "Show the goal this workspace holds." },
  { name: "/goal", argument: "clear", summary: "Clear it." },
];

/**
 * The command a line is, or nothing.
 *
 * A command word is letters only and is followed by the end of the line or a space, so `/goal` is one
 * and `/goals.json` and `/Users/example` are not.
 */
export function chatCommand(line: string): ChatCommand | null {
  const said = line.trim();
  const match = /^\/([a-z]+)(?:\s+([\s\S]*))?$/i.exec(said);
  if (!match) return null;
  const [, word, rest] = match;
  const argument = (rest ?? "").trim();
  if (word?.toLowerCase() !== "goal") return null;
  if (argument === "") return { kind: "goal.show" };
  if (/^(clear|none|off|remove)$/i.test(argument)) return { kind: "goal.clear" };
  return { kind: "goal.set", text: argument };
}

/** What a reader is told when they type the command with nothing to act on. */
export function commandHelp(): string {
  return CHAT_COMMANDS.map(({ name, argument, summary }) => `${name}${argument ? ` ${argument}` : ""} — ${summary}`).join("\n");
}
