import { accountingPayload } from "./token-usage.js";
import type { EventEnvelope } from "@imbra/client-contracts";
import { GatewayError, type ClientGateway } from "./gateway.js";
import { EventProjection } from "./event-replay.js";

/** Read bounded history pages, retaining only immutable context for the requested runs. */
export async function restoreContextHistory(
  gateway: Pick<ClientGateway, "replayEvents">,
  runs: ReadonlySet<string>,
  { cursor = null, maxPages = 200, maxMilliseconds = 5_000, onPage }: {
    cursor?: string | null;
    maxPages?: number;
    maxMilliseconds?: number;
    onPage: (events: readonly EventEnvelope[], cursor: string | null) => void;
  },
): Promise<{ cursor: string | null; complete: boolean; reason?: "yield" | "limit" }> {
  if (!Number.isSafeInteger(maxPages) || maxPages < 1) throw new Error("Invalid history page limit");
  if (!Number.isFinite(maxMilliseconds) || maxMilliseconds <= 0) throw new Error("Invalid history time budget");
  const started = performance.now();
  let projection = new EventProjection(cursor, { retain: 0, validateSubjectRevisions: false });
  let reset = false;
  for (let i = 0; i < maxPages; i += 1) {
    let page;
    try { page = await gateway.replayEvents(projection.cursor, 500); }
    catch (error) {
      if (!reset && projection.cursor !== null && error instanceof GatewayError &&
          error.status === 409 && error.code === "event_cursor_reset_required") {
        reset = true; projection = projection.forCursorReplay(); onPage([], null); continue;
      }
      throw error;
    }
    if (page.events.length > 500) throw new Error("History page exceeded the requested event limit");
    const events = projection.apply(page);
    onPage(events.filter(event => runs.has(event.subject_id) &&
      (["problem.submitted", "context_manifest", "context_change", "evidence.brief"].includes(event.event_type) || accountingPayload(event) !== undefined)), projection.cursor);
    if (!page.has_more) return { cursor: projection.cursor, complete: true };
    if (performance.now() - started >= maxMilliseconds) return { cursor: projection.cursor, complete: false, reason: "yield" };
  }
  return { cursor: projection.cursor, complete: false, reason: "limit" };
}
