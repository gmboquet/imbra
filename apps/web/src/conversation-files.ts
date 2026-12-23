/** How many files a conversation carries into its follow-up questions. */
import { t } from "./i18n.js";
export const CARRIED_FILES = 32;

const readable = (values: unknown): string[] =>
  [...new Set((Array.isArray(values) ? values : [])
    .filter((value): value is string => typeof value === "string" && value.startsWith("/") && value.length <= 4096))];

/** Client-owned grouping of references; the gateway validates every referenced file. */
export function conversationFiles(previous: unknown, added: readonly string[] = []): string[] {
  return readable([...(Array.isArray(previous) ? previous : []), ...added]).slice(-CARRIED_FILES);
}

/**
 * What one message sends, what the conversation keeps for its follow-ups, and what it stops carrying.
 *
 * Every file attached to this message goes with it. The cap is on what a conversation carries forward,
 * and it was applied to the message too: forty files dropped showed forty ready chips and sent the newest
 * thirty-two, with "Sent." and nothing about `well-01` to `well-08`. Earlier files fill whatever room
 * the cap leaves; what the conversation no longer carries is returned so it can be said.
 */
export function filesForMessage(previous: unknown, added: readonly string[]): {
  send: string[];
  remember: string[];
  forgotten: string[];
} {
  const now = readable(added);
  const earlier = readable(previous).filter((path) => !now.includes(path));
  const room = Math.max(0, CARRIED_FILES - now.length);
  const send = [...(room === 0 ? [] : earlier.slice(-room)), ...now];
  const remember = send.slice(-CARRIED_FILES);
  const forgotten = [...earlier, ...now].filter((path) => !remember.includes(path));
  return { send, remember, forgotten };
}

export function renderConversationFiles(root: HTMLElement, paths: readonly string[], remove: (path: string) => void, preview?: (path: string) => void): void {
  root.replaceChildren(); root.hidden = paths.length === 0;
  root.className = "conversation-sources"; root.setAttribute("aria-label", t("chat.filesUsedForFollowUp"));
  if (!paths.length) return;
  const label = document.createElement("span"); label.textContent = t("chat.inThisChat"); root.append(label);
  for (const path of paths) {
    const name = path.split("/").pop() ?? path;
    const button = document.createElement("button"); button.type = "button";
    button.textContent = name + " ×"; button.title = t("chat.removeFromThisChatThe");
    button.setAttribute("aria-label", t("chat.removeFromThisChat", { name }));
    button.addEventListener("click", () => remove(path));
    if (preview) {
      const chip = document.createElement("span"); chip.className = "conversation-source-chip";
      const open = document.createElement("button"); open.type = "button"; open.textContent = name;
      open.setAttribute("aria-label", t("chat.preview2", { name })); open.addEventListener("click", () => preview(path));
      button.textContent = "×"; button.className = "conversation-source-remove";
      chip.append(open, button); root.append(chip);
    } else root.append(button);
  }
}

/**
 * What the workspace read from a file, in the order it was read.
 *
 * A file a conversation carries was read into the store before it could be sent, so the store already
 * holds its text as passages — and that text is all a non-picture file can show here, because the
 * daemon serves the bytes of pictures only. The passages are *not* the file: a long one is read as
 * windows that overlap, so joining them would print a document nobody wrote. They are ordered by the
 * index the reader gave each one (`…#r12.3`), and kept separate.
 */
export function passagesFor(
  claims: readonly { claim_id: string; statement: string; source_path?: string | null }[],
  path: string,
): string[] {
  const unordered = Number.MAX_SAFE_INTEGER;
  const order = (id: string): [number, number] => {
    const found = /#r(\d+)\.(\d+)$/.exec(id);
    return found ? [Number(found[1]), Number(found[2])] : [unordered, unordered];
  };
  return claims
    .map((claim, index) => ({ claim, index, at: order(claim.claim_id) }))
    .filter(({ claim }) => claim.source_path === path)
    .sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1] || a.index - b.index)
    .map(({ claim }) => claim.statement);
}

/** Passages as one text, each under a line saying which it is, so an overlap reads as two passages. */
export function joinPassages(passages: readonly string[]): string {
  if (passages.length === 1) return passages[0]!;
  return passages.map((passage, index) => `── ${index + 1} / ${passages.length} ──\n${passage}`).join("\n\n");
}
