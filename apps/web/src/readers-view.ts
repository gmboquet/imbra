/**
 * Which model reads each kind of file, chosen once in Settings.
 *
 * The Library asked for a model beside every import ("Read pictures with …"), so the choice had to be
 * made again each time and was lost as soon as the page reloaded. The daemon now keeps it
 * (`readers.picture`, published as `imbra.app:readers`); this draws the choice in Settings, the only
 * place it is shown. A file already read can still be read again with another model, from the
 * Library's file list.
 */
import { t } from "./i18n.js";

export interface ReaderOption {
  /** `provider:model`, as the setting stores it. */
  value: string;
  model: string;
  provider: string;
  local: boolean;
}

export interface Readers {
  /** Whether the daemon published the setting; an older one does not. */
  present: boolean;
  picture: {
    /** What was chosen in Settings; null for the machine's own choice. */
    chosen: string | null;
    /** What reads pictures now, and why: chosen here, the default provider's model, or found by the machine. */
    effective: (ReaderOption & { how: "chosen" | "configured" | "automatic" }) | null;
    options: ReaderOption[];
  };
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");
const record = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

function option(raw: unknown): ReaderOption | null {
  const row = record(raw);
  const value = text(row?.["value"]);
  const model = text(row?.["model"]);
  if (row === null || value === "" || model === "") return null;
  return { value, model, provider: text(row["provider"]), local: row["local"] === true };
}

export function readReaders(raw: unknown): Readers {
  const root = record(raw);
  const picture = record(root?.["picture"]);
  const effective = option(picture?.["effective"]);
  const how = text(record(picture?.["effective"])?.["how"]);
  return {
    present: root !== null && picture !== null,
    picture: {
      chosen: text(picture?.["chosen"]) || null,
      effective: effective === null ? null : { ...effective, how: how === "chosen" || how === "configured" ? how : "automatic" },
      options: (Array.isArray(picture?.["options"]) ? (picture!["options"] as unknown[]) : []).flatMap((entry) => {
        const read = option(entry);
        return read === null ? [] : [read];
      }),
    },
  };
}

/** A model as the lists name it: its name, and where it runs when that is not this machine. */
export function readerName(reader: Pick<ReaderOption, "model" | "provider" | "local">): string {
  return reader.local ? reader.model : t("readers.remoteModel", { model: reader.model, provider: reader.provider });
}

/** The select's first entry: the machine's own choice, named where it is known. */
function automaticLabel(readers: Readers): string {
  const now = readers.picture.effective;
  return now !== null && now.how !== "chosen" ? t("readers.automaticNamed", { model: readerName(now) }) : t("readers.automatic");
}

export interface PictureReaderOptions {
  /** Keep the choice; resolves to whether the daemon took it. */
  choose(picture: string | null): Promise<boolean>;
}

/** The picture reader's row in Settings › Readers. */
export function renderPictureReader(host: HTMLElement, readers: Readers, options: PictureReaderOptions): void {
  host.hidden = !readers.present;
  if (!readers.present) return;
  let select = host.querySelector<HTMLSelectElement>(".reader-choice");
  let note = host.querySelector<HTMLParagraphElement>(".reader-note");
  if (select === null || note === null) {
    host.replaceChildren();
    const row = document.createElement("div");
    row.className = "reader-row";
    const label = document.createElement("label");
    label.className = "reader-kind";
    label.textContent = t("readers.pictures");
    select = document.createElement("select");
    select.className = "reader-choice";
    select.id = "reader-picture";
    label.htmlFor = select.id;
    note = document.createElement("p");
    note.className = "muted reader-note";
    const picker = select;
    const said = note;
    picker.addEventListener("change", () => {
      const wanted = picker.value === "" ? null : picker.value;
      picker.disabled = true;
      said.hidden = false;
      said.textContent = t("readers.saving");
      void options.choose(wanted).finally(() => { picker.disabled = false; });
    });
    row.append(label, select);
    host.append(row, note);
  }
  // Rebuilt only when what it offers changed, so an open list is not replaced under the pointer.
  const entries: Array<[string, string]> = [["", automaticLabel(readers)], ...readers.picture.options.map((o): [string, string] => [o.value, readerName(o)])];
  const signature = JSON.stringify(entries);
  if (select.dataset["offered"] !== signature) {
    select.replaceChildren(...entries.map(([value, label]) => {
      const entry = document.createElement("option");
      entry.value = value;
      entry.textContent = label;
      return entry;
    }));
    select.dataset["offered"] = signature;
  }
  if (!select.disabled) select.value = readers.picture.chosen ?? "";
  // The menu already names the model, chosen or automatic; a line under it said so again. Said only
  // when nothing can read pictures, which the menu cannot show.
  note.textContent = readers.picture.effective === null ? t("readers.noPictureReader") : "";
  note.hidden = note.textContent === "";
}
