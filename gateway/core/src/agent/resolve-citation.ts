import { readFile, stat } from "node:fs/promises";
import { isWellLog, readWellLog } from "./well-log.js";
import { looksLikeSqlite, rowAt } from "./database.js";
import { isCbvs, readCbvsInfo, readTrace } from "./cbvs.js";
import { envelopeOf } from "./waveform.js";
import { pagesOf } from "./pdf-pages.js";
import { readWindow } from "./raster-window.js";
import { decodePdf } from "./document-decode.js";
import { inflateRawSync, inflateSync } from "node:zlib";

function decodeStream(body: Buffer, header: string): { text: string; unread: string | null } {
  let bytes = body;
  if (/FlateDecode/.test(header)) {
    try {
      bytes = inflateSync(body);
    } catch {

      try {
        bytes = inflateRawSync(body.subarray(2));
      } catch {
        return { text: "", unread: "the stream could not be inflated" };
      }
    }
  } else if (/DCTDecode|JPXDecode|CCITTFaxDecode/.test(header)) {
    return { text: "", unread: "the page is an image, which is what the vision model is for" };
  }
  const wrapped = Buffer.concat([Buffer.from("stream\n", "latin1"), bytes, Buffer.from("\nendstream", "latin1")]);
  const out = decodePdf(wrapped);
  return { text: out.text, unread: out.unread[0] ?? null };
}
import type { Citation, Locator } from "./locator.js";

export class ResolveError extends Error {}

export interface Resolved {
  kind: Locator["kind"];
  source: string;

  content: unknown;

  covers: string;
  because: string;
}

export interface Unresolved {
  kind: Locator["kind"];
  source: string;

  needs: string;
  because: string;
}

const MAX_BYTES = 4 * 1024 * 1024;

export async function resolveCitation(citation: Citation): Promise<Resolved | Unresolved> {
  const lost = citation.through.filter((step) => !step.preservesPosition);
  if (lost.length > 0) {
    return {
      kind: citation.locator.kind,
      source: citation.source,
      needs: "a chain that keeps position, or a locator recomputed after the step that lost it",
      because: `${lost[0]!.operator} does not preserve position, so this citation points at ` +
        `${citation.source} as a whole. Following the locator would open a specific place in the ` +
        "right file and it would be the wrong place.",
    };
  }

  const locator = citation.locator;
  let exists: boolean;
  try {
    exists = (await stat(citation.source)).isFile();
  } catch {
    exists = false;
  }
  if (!exists) {
    return {
      kind: locator.kind, source: citation.source,
      needs: "the source file, which is not on this machine at this path",
      because: `${citation.source} is not here. The citation may be sound and this machine cannot follow it.`,
    };
  }

  switch (locator.kind) {
    case "byte_range": {
      const length = locator.to - locator.from;
      if (length > MAX_BYTES) {
        return {
          kind: locator.kind, source: citation.source,
          needs: `a smaller range; this names ${length} bytes and the limit here is ${MAX_BYTES}`,
          because: "A range this large is a file, not a citation, and returning it inline would " +
            "push megabytes through a response that exists to show somebody a passage.",
        };
      }
      const bytes = (await readFile(citation.source)).subarray(locator.from, locator.to);
      return {
        kind: locator.kind, source: citation.source,
        content: bytes.toString("utf8"),
        covers: `${bytes.length} of the ${length} bytes named`,
        because: bytes.length === length
          ? `Read ${length} bytes at offset ${locator.from}.`
          : `The file ends before ${locator.to}; ${bytes.length} bytes were there.`,
      };
    }

    case "curve_interval": {
      const bytes = await readFile(citation.source);
      if (!isWellLog(bytes)) {
        return {
          kind: locator.kind, source: citation.source,
          needs: "a Log ASCII Standard file; this one is not one",
          because: `${citation.source} does not begin like a LAS file, so a curve interval cannot be read from it.`,
        };
      }
      const log = readWellLog(bytes);
      const curve = log.curves.find((c) => c.mnemonic === locator.mnemonic);
      if (curve === undefined) {
        return {
          kind: locator.kind, source: citation.source,
          needs: `a curve called ${locator.mnemonic}; this log has ${log.curves.map((c) => c.mnemonic).join(", ")}`,
          because: `The citation names ${locator.mnemonic} and the file does not contain it. Either the ` +
            "citation is wrong or this is a different file with the same name.",
        };
      }

      if (log.depthUnit !== null && log.depthUnit.toUpperCase() !== locator.unit.toUpperCase()) {
        return {
          kind: locator.kind, source: citation.source,
          needs: `a citation in ${log.depthUnit}; this one is in ${locator.unit}`,
          because: `The log records depth in ${log.depthUnit} and the citation names ${locator.unit}. ` +
            "Converting would hide that one of the two is wrong about this file.",
        };
      }
      const readings: { depth: number; value: number }[] = [];
      for (const [n, depth] of log.depths.entries()) {
        if (depth < locator.from || depth > locator.to) continue;
        const value = curve.values[n];

        if (value === null || value === undefined) continue;
        readings.push({ depth, value });
      }
      return {
        kind: locator.kind, source: citation.source,
        content: { mnemonic: curve.mnemonic, unit: curve.unit, depthUnit: log.depthUnit, readings },
        covers: readings.length === 0
          ? `no readings between ${locator.from} and ${locator.to} ${locator.unit}`
          : `${readings.length} readings, ${readings[0]!.depth} to ${readings.at(-1)!.depth} ${locator.unit}`,
        because: readings.length === 0
          ? `The interval ${locator.from}–${locator.to} ${locator.unit} is inside this file and ${curve.mnemonic} ` +
            "recorded nothing across it. That is a finding about the log, not a failure to read it."
          : `${readings.length} readings of ${curve.mnemonic} over the cited interval.`,
      };
    }

    case "time_span": {

      try {
        const envelope = await envelopeOf(citation.source, {
          buckets: 400,
          from: locator.fromMs / 1000,
          to: locator.toMs / 1000,
        });
        return {
          kind: locator.kind, source: citation.source,
          content: {
            buckets: envelope.buckets,
            secondsPerBucket: envelope.secondsPerBucket,
            duration: envelope.duration,
            peak: envelope.peak,
          },
          covers: `${envelope.duration.toFixed(2)} s as ${envelope.buckets.length} buckets`,
          because: `${envelope.says} The samples themselves are not returned: that would be a download ` +
            "rather than a citation.",
        };
      } catch (error) {
        return {
          kind: locator.kind, source: citation.source,
          needs: "a decodable recording",
          because: error instanceof Error ? error.message : "The span could not be decoded.",
        };
      }
    }

    case "seismic_trace": {
      if (!isCbvs(await readFile(citation.source).then((b) => b.subarray(0, 8)))) {
        return {
          kind: locator.kind, source: citation.source,
          needs: "a CBVS volume; SEG-Y and SU samples are not read here yet",
          because: `${citation.source} is not CBVS. This runtime reads SEG-Y and SU headers and does ` +
            "not read their samples, so a trace citation into one cannot be followed.",
        };
      }
      const volume = await readCbvsInfo(citation.source);
      if (locator.trace === undefined) {
        return {
          kind: locator.kind, source: citation.source,
          needs: "the trace index; an inline and crossline alone need the position directory",
          because: "This citation names a bin and not a stored trace. Turning one into the other needs " +
            "the position directory, which is only decoded for files that store explicit coordinates.",
        };
      }
      try {
        const trace = await readTrace(volume, locator.trace, locator.component ?? 0);
        return {
          kind: locator.kind, source: citation.source,
          content: {
            component: trace.component, inline: trace.inline, crossline: trace.crossline,
            x: trace.x, y: trace.y, domain: locator.domain, samples: trace.samples,
          },
          covers: `${trace.samples.length} samples of ${trace.component}` +
            (locator.component === undefined && volume.components.length > 1
              ? ` (the citation names no component and this volume holds ${volume.components.length}, so the first was read)`
              : ""),
          because: `${trace.because} The citation says these are in ${locator.domain}; nothing in the ` +
            "file does, so that is the caller's statement rather than the volume's.",
        };
      } catch (error) {
        return {
          kind: locator.kind, source: citation.source,
          needs: "a readable position directory",
          because: error instanceof Error ? error.message : "The trace could not be read.",
        };
      }
    }

    case "raster_window":
      try {
        const pixels = await readWindow(citation.source, locator.window, locator.band ?? 0);
        return {
          kind: locator.kind, source: citation.source,
          content: {
            window: pixels.window, band: pixels.band, format: pixels.format,
            values: pixels.values,
            ...(locator.crs === undefined ? {} : { crs: locator.crs }),
            ...(locator.bounds === undefined ? {} : { bounds: locator.bounds }),
          },
          covers: `${pixels.values.length} pixels of band ${pixels.band}`,
          because: pixels.because +
            (locator.band === undefined
              ? " The citation names no band and the first was read."
              : ""),
        };
      } catch (error) {

        return {
          kind: locator.kind, source: citation.source,
          needs: "a raster layout this decodes: striped, interleaved, uncompressed or deflate",
          because: error instanceof Error ? error.message : "The window could not be read.",
        };
      }

    case "database_row": {
      if (!(await looksLikeSqlite(citation.source))) {
        return {
          kind: locator.kind, source: citation.source,
          needs: "a SQLite database; this file does not begin like one",
          because: `${citation.source} is not a SQLite database, so the row cannot be found in it. ` +
            "Other database engines are reached over a connection rather than a path, and nothing here does that yet.",
        };
      }
      try {
        const row = rowAt(citation.source, locator.table, locator.key);
        if (row === null) {
          return {
            kind: locator.kind, source: citation.source,
            needs: `a row keyed ${locator.key} in ${locator.table}; there is none`,
            because: `${locator.table} has no row with that key. Either it was deleted after the ` +
              "citation was made, or the citation names a different database with the same shape.",
          };
        }
        return {
          kind: locator.kind, source: citation.source,
          content: row.values,
          covers: `one row of ${locator.table}`,
          because: row.because,
        };
      } catch (error) {
        return {
          kind: locator.kind, source: citation.source,
          needs: "a citable table",
          because: error instanceof Error ? error.message : "The row could not be read.",
        };
      }
    }

    case "document_page": {
      const bytes = await readFile(citation.source);
      if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") {
        return {
          kind: locator.kind, source: citation.source,
          needs: "a PDF; only PDF pages are followed here",
          because: `${citation.source} is not a PDF. A page citation into a word-processor document ` +
            "names a page the format itself does not record — pagination there is the renderer's, not the file's.",
        };
      }
      try {
        const paged = pagesOf(bytes, decodeStream);
        const found = paged.pages[locator.page - 1];
        if (found === undefined) {
          return {
            kind: locator.kind, source: citation.source,
            needs: `a page ${locator.page}; this document has ${paged.pages.length}`,
            because: `The citation names page ${locator.page} and ${citation.source} has ` +
              `${paged.pages.length}. Either the citation is wrong or this is a different revision.`,
          };
        }
        return {
          kind: locator.kind, source: citation.source,
          content: { page: found.page, text: found.text, of: paged.pages.length, order: paged.order },
          covers: found.text === ""
            ? `page ${found.page}, which yields no text`
            : `page ${found.page} of ${paged.pages.length}, ${found.text.length} characters`,

          because: `${paged.says}` +
            (locator.crop === undefined
              ? ""
              : " The citation names a region of the page and this returns the whole page's text: " +
                "cropping needs the glyph positions, which this extractor does not keep.") +
            (paged.order === "object-order"
              ? " These page numbers came from object order and may not match a viewer's."
              : ""),
        };
      } catch (error) {
        return {
          kind: locator.kind, source: citation.source,
          needs: "a PDF this can page",
          because: error instanceof Error ? error.message : "The page could not be read.",
        };
      }
    }

    default:
      return {
        kind: locator.kind, source: citation.source,
        needs: `a reader for ${locator.kind}`,
        because: `${locator.kind} citations are recorded and nothing here follows one yet.`,
      };
  }
}

export function wasResolved(result: Resolved | Unresolved): result is Resolved {
  return "content" in result;
}
