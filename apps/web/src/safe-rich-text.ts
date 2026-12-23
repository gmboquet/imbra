export type RichBlock =
  | { kind: "paragraph"; text: string }
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "code"; language: string | null; text: string }
  | { kind: "math"; text: string };

export interface RichTextLimits {
  maxCharacters: number;
  maxBlocks: number;
  maxBlockCharacters: number;
}

const DEFAULT_LIMITS: RichTextLimits = {
  maxCharacters: 128 * 1024,
  maxBlocks: 1_000,
  maxBlockCharacters: 32 * 1024,
};

export class RichTextError extends Error {}

/** Parse a deliberately small, inert scientific-text subset.
 *
 * Raw HTML is never interpreted. The renderer below uses only `textContent`.
 */
export function parseSafeRichText(
  source: string,
  limits: Partial<RichTextLimits> = {},
): RichBlock[] {
  const policy = { ...DEFAULT_LIMITS, ...limits };
  if (
    !Number.isSafeInteger(policy.maxCharacters) ||
    !Number.isSafeInteger(policy.maxBlocks) ||
    !Number.isSafeInteger(policy.maxBlockCharacters) ||
    policy.maxCharacters <= 0 ||
    policy.maxBlocks <= 0 ||
    policy.maxBlockCharacters <= 0
  ) {
    throw new RichTextError("rich-text limits must be positive safe integers");
  }
  if (source.length > policy.maxCharacters) {
    throw new RichTextError(`rich text exceeds ${policy.maxCharacters} characters`);
  }
  const lines = source.replaceAll("\r\n", "\n").split("\n");
  const blocks: RichBlock[] = [];
  let paragraph: string[] = [];
  let fence: { language: string | null; lines: string[] } | null = null;
  const emit = (block: RichBlock) => {
    if (block.text.length > policy.maxBlockCharacters) {
      throw new RichTextError(`rich-text block exceeds ${policy.maxBlockCharacters} characters`);
    }
    blocks.push(block);
    if (blocks.length > policy.maxBlocks) {
      throw new RichTextError(`rich text exceeds ${policy.maxBlocks} blocks`);
    }
  };
  const flushParagraph = () => {
    if (paragraph.length) emit({ kind: "paragraph", text: paragraph.join("\n") });
    paragraph = [];
  };

  for (const line of lines) {
    if (fence !== null) {
      if (line.trim() === "```") {
        emit({ kind: "code", language: fence.language, text: fence.lines.join("\n") });
        fence = null;
      } else {
        fence.lines.push(line);
      }
      continue;
    }
    const opening = line.match(/^```([A-Za-z0-9_+-]*)\s*$/);
    if (opening) {
      flushParagraph();
      fence = { language: opening[1] || null, lines: [] };
      continue;
    }
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      flushParagraph();
      emit({
        kind: "heading",
        level: heading[1]!.length as 1 | 2 | 3,
        text: heading[2]!,
      });
      continue;
    }
    const math = line.match(/^\$\$(.*)\$\$$/);
    if (math) {
      flushParagraph();
      emit({ kind: "math", text: math[1]! });
      continue;
    }
    if (!line.trim()) {
      flushParagraph();
    } else {
      paragraph.push(line);
    }
  }
  if (fence !== null) throw new RichTextError("unterminated code fence");
  flushParagraph();
  return blocks;
}

export function safeLinkTarget(
  raw: string,
  base = globalThis.location?.href ?? "https://invalid.local/",
): string | null {
  try {
    const url = new URL(raw, base);
    return url.protocol === "https:" || url.protocol === "mailto:" ? url.href : null;
  } catch {
    return null;
  }
}

export function renderSafeRichText(container: HTMLElement, source: string): void {
  const fragment = document.createDocumentFragment();
  for (const block of parseSafeRichText(source)) {
    if (block.kind === "heading") {
      const heading = document.createElement(`h${block.level}`);
      heading.textContent = block.text;
      fragment.append(heading);
    } else if (block.kind === "code") {
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      code.textContent = block.text;
      if (block.language) code.dataset.language = block.language;
      pre.append(code);
      fragment.append(pre);
    } else if (block.kind === "math") {
      const math = document.createElement("div");
      math.className = "math";
      math.setAttribute("role", "math");
      math.textContent = block.text;
      fragment.append(math);
    } else {
      const paragraph = document.createElement("p");
      paragraph.textContent = block.text;
      fragment.append(paragraph);
    }
  }
  container.replaceChildren(fragment);
}
