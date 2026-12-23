import { conversationContextPayload } from "../conversation-events.js";
import type { PreviewSource } from "../resource-preview-events.js";
import { dataKind } from "../data-kinds.js";
import type { JsonObject } from "@imbra/client-contracts";
import { upsert } from "../conversation-store.js";
import { t } from "../i18n.js";
import { install } from "./core.js";
import { nowRFC3339, identifier, errorMessage } from "./support.js";

/*
 * Reading formats nothing here reads yet: the readers the daemon has, and teaching it a new one from
 * a chat.
 */

declare module "./core.js" {
  interface WorkbenchApp {
    formatsNow(): { extensions: Set<string>; proposed: Set<string> };
    openFormatProposals(): Set<string>;
    chatFileSource(path: string): import("../resource-preview-events.js").PreviewSource;
    teachFormat(path: string): Promise<void>;
  }
}

install({
  /** What the daemon last said about the formats it reads through adapters and the readers being taught. */
  formatsNow(): { extensions: Set<string>; proposed: Set<string> } {
    const raw = this.state?.session?.extensions?.["imbra.app:formats"] as
      | { adapters?: Array<{ extensions?: unknown }>; proposals?: Array<{ id?: unknown; state?: unknown }> } | null | undefined;
    const extensions = new Set<string>();
    for (const adapter of raw?.adapters ?? []) {
      for (const extension of Array.isArray(adapter.extensions) ? adapter.extensions : []) if (typeof extension === "string") extensions.add(extension.toLowerCase());
    }
    const proposed = new Set<string>();
    for (const proposal of raw?.proposals ?? []) if (proposal.state === "proposed" && typeof proposal.id === "string") proposed.add(proposal.id);
    return { extensions, proposed };
  },

  openFormatProposals(): Set<string> {
    return this.formatsNow().proposed;
  },

  /**
   * A file a message carried, as the source its inline reader reads.
   *
   * The same bytes routes the chip's preview uses -- pictures and recordings by path, everything else
   * drawn by the daemon -- and marked `adapted` when a format adapter this workspace was taught claims
   * its extension, which only the daemon's list can say.
   */
  chatFileSource(path: string): import("../resource-preview-events.js").PreviewSource {
    const kind = dataKind(null, null, path);
    const extension = /\.[^./]+$/.exec(path)?.[0]?.toLowerCase() ?? "";
    const href = /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(path) ? this.gateway.previewUrl(path) || null
      : kind === "audio" || kind === "video" ? this.gateway.mediaUrl(path) || null : null;
    return {
      path, label: path.split("/").pop() ?? path, kind, href, mediaType: null, sizeBytes: null,
      ...(extension && this.formatsNow().extensions.has(extension) ? { adapted: true } : {}),
    };
  },

  /**
   * Teach the workspace to read a file's format.
   *
   * Sent from the open chat and recorded against it, like a message: the daemon starts the run that
   * writes the reader under this command, and the chat binds the run by the command that caused it.
   * The model answering is the composer's current choice, so a person who picked a stronger model for
   * a hard format gets it here too.
   */
  async teachFormat(path: string): Promise<void> {
    const conversation = this.stored.conversations.find((c) => c.id === this.activeConversation);
    const commandID = identifier("command");
    if (conversation) {
      this.stored = upsert(this.stored, { ...conversation, commandIds: [...(conversation.commandIds ?? []), commandID] });
      this.persistConversations();
    }
    const payload: JsonObject = { path, ...conversationContextPayload(conversation) };
    const scope = this.state.session.authority.writable_scopes[0];
    if (!scope) { this.announce("This session has no writable project scope.", true); return; }
    try {
      await this.gateway.submitCommand({
        schema_version: "1.0.0",
        command_id: commandID,
        client_request_id: identifier("web"),
        // Fresh each press: teaching again after a discarded reader is the point of pressing again.
        idempotency_key: `format.teach:${commandID}`,
        command_type: "format.teach",
        target_id: this.state?.problem?.problem_id ?? null,
        scope,
        payload,
        authority: this.state.session.authority,
        issued_at: nowRFC3339(),
        deadline: new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
        expected_revision: this.state.program.revision,
        extensions: { "imbra.app:surface": "web" },
      });
      this.announce(t("chat.teachStarted"));
    } catch (error) {
      this.announce(errorMessage(error, t("chat.teachFailed")), true);
    }
  },
});
