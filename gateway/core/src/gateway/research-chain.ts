import type { EventEnvelope } from "../contracts/models.js";

export interface ChainEntry {
  call_id: string;
  sequence: number;

  tool: string;
  tool_name?: string;
  persona?: string;
  model?: string;
  occurred_at?: string;
  args: Record<string, unknown>;

  result: string;
  ok: boolean;

  started_at_s?: number;
  duration_s?: number;

  modality?: string;
}

const KIND_BY_EXTENSION: Record<string, string> = {
  png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", tif: "image", tiff: "image", bmp: "image", heic: "image",
  csv: "table", tsv: "table", xlsx: "table", xls: "table", parquet: "table",
  pdf: "text", md: "text", txt: "text", docx: "text", pptx: "text", html: "text",
  wav: "audio", mp3: "audio", m4a: "audio", flac: "audio", ogg: "audio",
  mp4: "video", mov: "video", mkv: "video", webm: "video",
};

function modalityOf(tool: string, args: Record<string, unknown>): string | undefined {
  if (/describe_image|look_at_image|view_image/.test(tool)) return "image";
  if (/transcribe|listen/.test(tool)) return "audio";
  const files = [args["path"], args["file"], ...(Array.isArray(args["contextFiles"]) ? args["contextFiles"] : [])]
    .filter((file): file is string => typeof file === "string");
  for (const file of files) {
    const kind = KIND_BY_EXTENSION[file.split(".").pop()?.toLowerCase() ?? ""];
    if (kind) return kind;
  }
  return undefined;
}

export const CHAIN_RESULT_CHARS = 1_500;

interface CallEvent { type?: unknown; id?: unknown; name?: unknown; input?: unknown; output?: unknown; isError?: unknown }

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function researchChain(events: readonly EventEnvelope[]): ChainEntry[] {
  const asked = events.find((event) => event.event_type === "problem.submitted");
  const start = asked ? Date.parse(asked.occurred_at) : Number.NaN;
  const open = new Map<string, { tool: string; args: Record<string, unknown>; at: number }>();
  const chain: ChainEntry[] = [];
  const models = new Map<string, string>();
  for (const event of events) {
    if (event.event_type === "delegation_start" && typeof event.payload["id"] === "string" && typeof event.payload["model"] === "string") {
      models.set(event.payload["id"], event.payload["model"]);
    }
  }
  const take = (who: string | null, call: CallEvent, at: number, delegation?: string): void => {
    if (typeof call.id !== "string" || typeof call.name !== "string") return;
    const key = `${delegation ?? who ?? ""}\u0000${call.id}`;
    if (call.type === "tool_call") {
      open.set(key, { tool: who ? `${who} › ${call.name}` : call.name, args: record(call.input) ? call.input : {}, at });
      return;
    }
    if (call.type !== "tool_result") return;
    const made = open.get(key);
    open.delete(key);
    const said = typeof call.output === "string" ? call.output : JSON.stringify(call.output ?? "");
    const entry: ChainEntry = {
      call_id: delegation ? `${delegation}/${call.id}` : who ? `${who}:${call.id}` : call.id,
      sequence: chain.length + 1,
      tool: made?.tool ?? (who ? `${who} › ${call.name}` : call.name),
      args: made?.args ?? {},
      result: said.length > CHAIN_RESULT_CHARS ? `${said.slice(0, CHAIN_RESULT_CHARS)}…` : said,
      ok: call.isError !== true,
      tool_name: call.name,
      ...(who ? { persona: who } : {}),
      ...(delegation && models.has(delegation) ? { model: models.get(delegation)! } : {}),
      ...(Number.isFinite(at) ? { occurred_at: new Date(at).toISOString() } : {}),
    };
    const began = made?.at ?? Number.NaN;
    if (Number.isFinite(start) && Number.isFinite(began)) entry.started_at_s = Math.max(0, (began - start) / 1000);
    if (Number.isFinite(began) && Number.isFinite(at)) entry.duration_s = Math.max(0, (at - began) / 1000);
    const kind = modalityOf(entry.tool, entry.args);
    if (kind) entry.modality = kind;
    chain.push(entry);
  };
  for (const event of events) {
    const at = Date.parse(event.occurred_at);
    if (event.event_type === "tool_call" || event.event_type === "tool_result") {
      take(null, { ...(event.payload as CallEvent), type: event.event_type }, at);
    } else if (event.event_type === "delegation_event") {
      const persona = typeof event.payload["persona"] === "string" ? event.payload["persona"] : "specialist";
      const inner = event.payload["event"];
      const delegation = typeof event.payload["id"] === "string" ? event.payload["id"] : undefined;
      if (record(inner)) take(persona, inner as CallEvent, at, delegation);
    }
  }

  const made = chain.map((entry, index) => ({ entry, index }))
    .sort((a, b) => (a.entry.started_at_s ?? Number.POSITIVE_INFINITY) - (b.entry.started_at_s ?? Number.POSITIVE_INFINITY) || a.index - b.index)
    .map(({ entry }, index) => ({ ...entry, sequence: index + 1 }));
  return made;
}
