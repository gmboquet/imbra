import { t } from "./i18n.js";

const MAX_FILES = 500;
const MAX_BYTES = 64 * 1024;
const MAX_CONTEXT = 2400;
const MAX_EXCERPTS = 3;
const formats = /\.(?:txt|md|csv|tsv)$/i;
const textType = /^(?:text\/(?:plain|markdown|x-markdown|csv|tsv|tab-separated-values)|application\/(?:csv|vnd\.ms-excel))(?:;|$)/i;
const sensitive = /密码|密碼|私钥|私鑰|密钥|金鑰|機密|机密|憑證|凭证|secret|password|passwd|passphrase|credential|private|confidential|api[ _.-]?key|access[ _.-]?key|token|wallet|keychain|(?:^|[^a-z])(?:auth|oauth|keys?|ssh|cookies?|sessions?|env|pem|id_rsa|id_ed25519|netrc|kubeconfig)(?:$|[^a-z])/i;

interface Entry {
  path: string;
  file: File;
}

function allowedPart(part: string): boolean {
  const name = part.normalize("NFKC");
  return !!name && name === name.trim() && !name.startsWith(".") &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\/:]/u.test(name) && !sensitive.test(name);
}

function mentioned(question: string, path: string): boolean {
  const name = path.normalize("NFC").toLowerCase();
  let start = question.indexOf(name);
  while (start >= 0) {
    const end = start + name.length;
    const before = question[start - 1] ?? "";
    const after = question.slice(end, end + 2);
    // A Chinese sentence may have no spaces on either side of a file name.
    const leftEdge = !/[\p{L}\p{N}._/\\-]/u.test(before) || /\p{Script=Han}/u.test(before);
    const rightEdge = !/^[\p{L}\p{N}_/\\-]|^\.[\p{L}\p{N}]/u.test(after) || /^\p{Script=Han}/u.test(after);
    if (leftEdge && rightEdge) return true;
    start = question.indexOf(name, start + 1);
  }
  return false;
}

/** File handles come from one browser directory selection and stay in memory.
 * The review list and the read operation share the same metadata-only selection. */
export class LocalFolder {
  private constructor(readonly name: string, private readonly entries: readonly Entry[]) {}

  get count(): number { return this.entries.length; }

  static from(files: ArrayLike<File>): LocalFolder {
    if (!Number.isSafeInteger(files.length) || files.length > MAX_FILES) throw new Error(t("settings.localFolderLimit"));
    const entries: Entry[] = [];
    const seen = new Set<string>();
    let root = "";
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (!file) continue;
      const raw = file.webkitRelativePath;
      if (!raw || raw.length > 180 || !formats.test(raw) || !Number.isSafeInteger(file.size) ||
          file.size <= 0 || file.size > MAX_BYTES || (file.type && !textType.test(file.type))) continue;
      const parts = raw.split("/");
      if (parts.length < 2 || parts.length > 12 || parts.at(-1) !== file.name || !parts.every(allowedPart)) continue;
      const folder = parts.shift()!;
      if (root && root !== folder) throw new Error(t("settings.localFolderEmpty"));
      root = folder;
      const path = parts.join("/");
      const key = path.normalize("NFC").toLowerCase();
      if (seen.has(key)) throw new Error(t("settings.localFolderEmpty"));
      seen.add(key);
      entries.push({ path, file });
    }
    if (!entries.length) throw new Error(t("settings.localFolderEmpty"));
    return new LocalFolder(root, entries.sort((a, b) => a.path.localeCompare(b.path)));
  }

  private select(question: string): Entry[] {
    const text = question.normalize("NFC").toLowerCase();
    const named = this.entries.filter(({ file, path }) =>
      mentioned(text, path) || mentioned(text, file.name) || mentioned(text, this.name + "/" + path));
    // A missing or excluded file must never cause unrelated files to be sent.
    if (named.length || /\.[a-z][a-z0-9]{0,11}\b/i.test(text)) return named.slice(0, MAX_EXCERPTS);
    return this.entries.slice(0, MAX_EXCERPTS);
  }

  names(question: string): string[] {
    return this.select(question).map(entry => entry.path);
  }

  async context(question: string): Promise<string> {
    const selected = this.select(question);
    const intro = t("settings.localFolderContext");
    const excerpts: string[] = [];
    for (const { file, path } of selected) {
      // Never substitute an unreviewed fourth file if one cannot be read.
      try {
        const bytes = await file.arrayBuffer();
        if (bytes.byteLength !== file.size || bytes.byteLength > MAX_BYTES) continue;
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
        if (!text || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text)) continue;
        const header = "\n\n[" + path + "]\n";
        const room = Math.floor((MAX_CONTEXT - intro.length) / selected.length) - header.length;
        if (room < 2) continue;
        const excerpt = text.length <= room ? text : text.slice(0, room - 1).replace(/[\ud800-\udbff]$/, "") + "…";
        excerpts.push(header + excerpt);
      } catch { /* Unreadable or invalid UTF-8. */ }
    }
    if (!excerpts.length) throw new Error(t("settings.localFolderRead"));
    return intro + excerpts.join("");
  }
}
