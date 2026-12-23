/**
 * What you dropped, sitting in the composer until you say what to do with it.
 *
 * Dropping a document into a chat used to switch the whole window to the Knowledge panel and index it
 * there. Everything about that was right except the part a person cares about: they were writing a
 * message, they wanted the file to be *part of that message*, and they were thrown onto a different
 * screen with their draft left behind. A file you dropped into a conversation belongs in the
 * conversation, visible, until you have asked your question about it.
 *
 * The file is still indexed — that is what makes it answerable at all, and it stays answerable in every
 * later conversation too. The chip is not a second copy of anything; it is a handle on the thing that
 * was just read, so a message can name it and a reader can see what the model was given.
 */

/** A file waiting in the composer. */
import { t } from "./i18n.js";
export interface Attachment {
  /** The absolute path the shell reported. Never shown: it is long, and the name is what identifies it. */
  path: string;
  /** Verified upload identity retained even when indexing fails. */
  artifactId?: string;
  /** Verified group member path; keeps companion files available to scientific previews. */
  previewPath?: string;
  /** Explicit native folder selection; never guess from a missing file extension. */
  directory?: boolean;
  mediaType?: string;
  sizeBytes?: number;
  /** The file's own name, which is what a person recognises. */
  name: string;
  /**
   * Where the reading has got to. A file still being read cannot be asked about yet.
   *
   * `unread` is the case that matters most and was missing: a picture nobody chose a model to look at.
   * The indexer walks it, records that it needs a vision model, and stores no passages — so the file is
   * in the workspace and says nothing. Reported as `ready`, which is what happened, a dropped photograph
   * sent the model hunting the filesystem with shell commands for an image it had never been shown, and
   * the question died waiting on four approvals nobody could see.
   */
  state: "reading" | "ready" | "unread" | "failed";
  /** What the indexer said, for the failed case — shown rather than swallowed. */
  detail?: string;
  /**
   * A blob URL for the picture itself, once fetched.
   *
   * Absent for anything that is not a picture, and absent until it arrives — the chip shows the glyph
   * for its type in the meantime rather than a gap where an image will later appear.
   */
  thumbnail?: string;
}

export const nameOf = (path: string): string => path.split("/").filter(Boolean).pop() ?? path;

/** Picture types worth showing as themselves rather than as a glyph. */
const PICTURES = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "tiff", "heic", "svg"]);

export const isPicture = (name: string): boolean =>
  PICTURES.has(name.toLowerCase().split(".").pop() ?? "");

/**
 * The glyph for a file, by what it is.
 *
 * Deliberately a character rather than an image: it needs no network, no build step and no colour
 * management, it scales with the text around it, and it survives the low-bandwidth display where
 * images are suppressed. The point is only to make a row scannable at a glance — the name does the
 * identifying.
 */
export function iconFor(name: string): string {
  const extension = name.toLowerCase().split(".").pop() ?? "";
  if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "tiff", "heic", "svg"].includes(extension)) return "🖼";
  if (extension === "pdf") return "📕";
  if (["doc", "docx", "odt", "rtf"].includes(extension)) return "📄";
  if (["xls", "xlsx", "csv", "tsv", "ods"].includes(extension)) return "📊";
  if (["ppt", "pptx", "odp", "key"].includes(extension)) return "📽";
  if (["mp3", "wav", "m4a", "flac", "aac", "ogg"].includes(extension)) return "🎵";
  if (["mp4", "mov", "avi", "mkv", "webm"].includes(extension)) return "🎬";
  if (["zip", "tar", "gz", "7z", "rar"].includes(extension)) return "🗜";
  // No extension at all is how a directory arrives, which is the commonest thing to drop.
  if (extension === "" || extension === name.toLowerCase()) return "📁";
  return "📄";
}

/**
 * What a chip says about itself beyond its name.
 *
 * Nothing, once it is ready: that is the ordinary state, and a label repeating it on every chip is the
 * same chrome as a permanent remove button — width spent saying what the absence of a problem already
 * says. Only a file that is still being read, or one that could not be, has something to add.
 */
function statusOf(attachment: Attachment): string | null {
  if (attachment.state === "reading") return t("chat.reading");
  if (attachment.state === "unread") return attachment.detail ?? t("chat.notReadChooseAModel");
  if (attachment.state === "failed") return attachment.detail ?? t("chat.couldNotBeRead");
  return attachment.detail ?? null;
}

/**
 * Draw the attachment row.
 *
 * Rebuilt whole on every change rather than patched: the list is at most a handful of items, and a
 * patched list is where stale rows and duplicated remove buttons come from.
 */
export function renderAttachments(
  container: HTMLElement,
  attachments: readonly Attachment[],
  preview?: (attachment: Attachment, trigger: HTMLElement) => void,
  /** Read a file again after it could not be read. Offered only where there is a file on disk to read. */
  retry?: (attachment: Attachment) => void,
): void {
  container.replaceChildren();
  // Hidden rather than empty, so the composer keeps its shape when nothing is attached.
  container.hidden = attachments.length === 0;
  if (attachments.length === 0) return;

  for (const attachment of attachments) {
    const chip = document.createElement("li");
    chip.className = "attachment";
    chip.dataset["path"] = attachment.path;
    chip.dataset["state"] = attachment.state;

    /*
     * A picture shows itself; everything else shows what kind of thing it is.
     *
     * A row of identical glyphs tells you that four files are attached and nothing about which four.
     * With photographs especially, the thumbnail *is* the name — "16750.jpg" identifies nothing, and
     * the whole reason for dropping an image into a conversation is that you can see it.
     *
     * The picture arrives as a blob fetched from the daemon rather than a `file://` URL, because the
     * desktop window's content policy admits images from itself, `blob:` and `data:` and nothing else.
     */
    const icon = document.createElement("span");
    icon.className = "attachment-icon";
    // Decorative: the name beside it says what this is, and a screen reader announcing "page facing
    // up" before every file name is noise.
    icon.setAttribute("aria-hidden", "true");
    if (isPicture(attachment.name) && attachment.thumbnail) {
      const shown = document.createElement("img");
      shown.className = "attachment-thumb";
      shown.src = attachment.thumbnail;
      shown.alt = "";
      icon.replaceChildren(shown);
    } else {
      icon.textContent = attachment.directory ? "📁" : iconFor(attachment.name);
    }

    const name = document.createElement("span");
    name.className = "attachment-name";
    name.textContent = attachment.name;
    // The path is worth having on hover, since two files can share a name.
    name.title = attachment.path;

    const note = statusOf(attachment);
    const status = document.createElement("span");
    status.className = "attachment-status muted";
    status.textContent = note ?? "";

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "attachment-remove";
    remove.dataset["removeAttachment"] = attachment.path;
    // Named for what it removes. Twenty-four buttons all announcing "Remove" is the same defect the
    // Retire buttons had, and one attachment row is where it starts.
    remove.setAttribute("aria-label", t("chat.remove", { name: attachment.name }));
    remove.textContent = "×";

    if (preview && (attachment.artifactId || attachment.path.startsWith("/"))) {
      const open = document.createElement("button"); open.type = "button"; open.className = "attachment-preview"; open.setAttribute("aria-label", attachment.directory ? t("actions.view", { name: attachment.name }) : t("chat.preview2", { name: attachment.name })); open.append(icon, name); open.addEventListener("click", () => preview(attachment, open)); chip.append(open);
    } else chip.append(icon, name);
    if (note !== null) chip.append(status);
    /*
     * A second try where one can help. A chip that failed offered only its ×, and the way to read the
     * file again was in the Library's results list, where nobody looking at a chat would think to go.
     * Only for a file staged on disk: a drop that failed before it was staged has no bytes to re-read.
     */
    if (retry && (attachment.state === "failed" || attachment.state === "unread") && attachment.path.startsWith("/")) {
      const again = document.createElement("button");
      again.type = "button";
      again.className = "attachment-retry";
      again.dataset["retryAttachment"] = attachment.path;
      again.setAttribute("aria-label", t("chat.retryAttachment2", { name: attachment.name }));
      again.textContent = t("chat.retryAttachment");
      again.addEventListener("click", () => retry(attachment));
      chip.append(again);
    }
    chip.append(remove);
    container.append(chip);
  }
}

/**
 * The paths that travel with a message.
 *
 * Only what was read: a path the model cannot retrieve is one it will be tempted to invent the contents
 * of, which is the one outcome worse than saying nothing.
 *
 * Sent as paths rather than woven into the message. Naming the file in the text made a model asked
 * about a folder called `droptest2` go looking for a file by that name and report having no content
 * from it — while the passage that answered the question sat in front of it labelled `zarquon.md`. The
 * attachment is not something to say; it is which passages to bring.
 */
export function attachedPaths(attachments: readonly Attachment[]): string[] {
  return attachments.filter((a) => a.state === "ready").map((a) => a.path);
}

/**
 * What an indexing run means for the chip that started it.
 *
 * A run that read nothing and left a picture waiting for a vision model has not attached anything —
 * saying "ready" there claims the model can see a photograph that nobody has looked at.
 */
export function stateFromReport(report: {
  root?: string;
  inspected_sources?: ReadonlyArray<{ path: string; format: string; content_sha256: string; size_bytes: number; ready_for: "analysis" }>;
  passages?: number;
  unchanged?: number;
  awaitingVision?: readonly string[];
  awaitingHearing?: readonly string[];
  failed?: ReadonlyArray<{ path?: string; because?: string }>;
  skipped?: ReadonlyArray<{ path?: string; because?: string }>;
}): { state: Attachment["state"]; detail?: string } {
  const waiting = report.awaitingVision ?? [];
  const unheard = report.awaitingHearing ?? [];
  const stored = (report.passages ?? 0) + (report.unchanged ?? 0);
  /*
   * Sound, which nothing on this machine can turn into words.
   *
   * Checked before the picture case and before the plain success, because an audio file produces no
   * passages, no `awaitingVision` entry and no failure — so it fell straight through to "ready" and a
   * recording sat in the composer claiming it had been read. That is the exact defect a dropped
   * photograph had: the chip said ready, the model had never been shown it, and the question died
   * looking for a file nobody had opened.
   *
   * Unlike a picture, no choice fixes this. Saying so is the whole message: there is nothing to go and
   * configure, and a prompt to pick a model would send somebody looking for a setting that is not there.
   */
  if (unheard.length > 0 && stored === 0) {
    return {
      state: "unread",
      detail:
        unheard.length === 1
          ? "not transcribed — the samples can be read, but nothing here turns them into words yet"
          : `${unheard.length} recordings — the samples can be read, but nothing here turns them into words yet`,
    };
  }
  if (waiting.length > 0 && stored === 0) {
    return {
      state: "unread",
      detail:
        waiting.length === 1
          ? "a picture — choose a model to read it under Knowledge"
          : `${waiting.length} pictures — choose a model to read them under Knowledge`,
    };
  }
  /*
   * A file the reader refused, and one that yielded nothing without saying why.
   *
   * Both fell through to "ready": a whitespace-only `blank.md` came back `failed: "decoded to no text"`
   * with no passages, and a `scan.xyz` no reader claims came back skipped, and each chip showed ready
   * with Send enabled — so both paths went out in the message as files the model could read. Nothing
   * stored is not an attachment, whatever the reason; the reason, when there is one, is the detail.
   */
  if (stored === 0 && !report.failed?.length && !report.skipped?.length && report.inspected_sources?.some(source => source.path === report.root && source.ready_for === "analysis" && source.format && /^[a-f0-9]{64}$/.test(source.content_sha256) && Number.isSafeInteger(source.size_bytes) && source.size_bytes > 0))
    return { state: "ready", detail: "Source inspected; ready for analysis" };
  if (stored === 0) {
    const refused = [...(report.failed ?? []), ...(report.skipped ?? [])];
    const because = refused.map((entry) => entry.because).find((reason): reason is string => typeof reason === "string" && reason !== "");
    if (refused.length > 0) {
      return { state: "failed", detail: because ?? "the reader refused it and did not say why" };
    }
    return { state: "unread", detail: "nothing was read out of it, and the reader gave no reason" };
  }
  return { state: "ready" };
}
