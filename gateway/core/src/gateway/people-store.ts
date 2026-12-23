import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { withCatalogFile, writeCatalogFile } from "./catalog-file.js";

import { enrol, match, matchRecording, type Match, type Voiceprint } from "../agent/voiceprints.js";
import type { HeardVoices, VoiceName } from "../agent/transcribe.js";

export class PeopleError extends Error {}
export class StalePersonError extends PeopleError {}
export class PersonEditTokenError extends PeopleError {}

export interface Person {
  personId: string;
  displayName: string;

  aliases: string[];
  handles: string[];
  voiceprintId: string | null;
  notes: string | null;
  createdAt: string;

  revision?: string;

  mergedInto?: string;
}

interface StoredVoiceprint {
  voiceprintId: string;
  personId: string;
  vector: number[];
  model: string;
  enrolledAt: string;
  samples: number;

  sampledFrom?: Array<{ audioPath: string; startMs: number; endMs: number }>;
  verified?: boolean;
}

interface Document {
  schema_version: "1.0.0";
  people: Person[];
  voiceprints: StoredVoiceprint[];
}

const EMPTY: Document = { schema_version: "1.0.0", people: [], voiceprints: [] };

const slug = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "person";

function personRevision(person: Person): string {
  return createHash("sha256").update(JSON.stringify([
    person.personId, person.displayName, person.aliases, person.handles,
    person.voiceprintId, person.notes, person.createdAt, person.mergedInto ?? null,
  ])).digest("hex");
}

function publicPerson(person: Person): Person {
  return { ...person, aliases: [...person.aliases], handles: [...person.handles], revision: personRevision(person) };
}

function checkPersonEdit(existing: Person | undefined, expectedRevision: string | undefined): void {
  if (expectedRevision === undefined) return;
  if (typeof expectedRevision !== "string" || expectedRevision.trim() === "") {
    throw new PersonEditTokenError("expected_revision must be a non-empty string.");
  }
  if (!existing || existing.mergedInto !== undefined || personRevision(existing) !== expectedRevision) {
    throw new StalePersonError("This person changed, was merged or was removed. Refresh People and review the current record before trying again.");
  }
}

const SAME_VOICE = 0.9;

export function namedAfterHearing(before: Pick<HeardRecording, "voices" | "named" | "model">, heard: HeardVoices): Record<string, string> {
  const unit = (vector: readonly number[]): number[] => {
    const size = Math.hypot(...vector);
    return size === 0 ? [...vector] : vector.map((value) => value / size);
  };
  const close = (a: readonly number[], b: readonly number[]): number => {
    if (a.length !== b.length) return -1;
    const [x, y] = [unit(a), unit(b)];
    return x.reduce((sum, value, at) => sum + value * y[at]!, 0);
  };
  const out: Record<string, string> = {};
  for (const [label, personId] of Object.entries(before.named ?? {})) {
    const was = before.voices.find((voice) => voice.label === label);
    if (!was) continue;
    if (before.model !== heard.model) continue;
    const best = heard.voices
      .map((voice) => ({ label: voice.label, score: close(was.embedding, voice.embedding) }))
      .sort((a, b) => b.score - a.score)[0];
    if (best !== undefined && best.score >= SAME_VOICE && out[best.label] === undefined) out[best.label] = personId;
  }
  return out;
}

export interface HeardRecording extends HeardVoices {
  path: string;
  contentHash: string;
  heardAt: string;

  named?: Record<string, string>;
}

export class PeopleStore {
  private readonly path: string;
  private readonly heardPath: string;
  private document: Document = { ...EMPTY, people: [], voiceprints: [] };

  constructor(cwd: string) {
    this.path = join(cwd, ".imbra-gateway", "people.json");
    this.heardPath = join(cwd, ".imbra-gateway", "voices-heard.json");
  }

  async keepHeard(recording: { path: string; contentHash: string; voices: HeardVoices }, now = new Date()): Promise<void> {
    await withCatalogFile(this.heardPath, async () => {
      const held = await this.readHeard();
      const before = held[recording.contentHash];
      if (before && before.path === recording.path && before.model === recording.voices.model &&
          JSON.stringify(before.voices) === JSON.stringify(recording.voices.voices)) return;

      const named = before?.named ? namedAfterHearing(before, recording.voices) : undefined;
      held[recording.contentHash] = { path: recording.path, contentHash: recording.contentHash, heardAt: now.toISOString(), ...recording.voices,
        ...(named && Object.keys(named).length > 0 ? { named } : {}) };
      await writeCatalogFile(this.heardPath, { schema_version: "1.0.0", recordings: held });
    });
  }

  async nameInRecording(contentHash: string, label: string, personId: string): Promise<void> {
    await withCatalogFile(this.heardPath, async () => {
      const held = await this.readHeard();
      const recording = held[contentHash];
      if (!recording) throw new PeopleError("that recording's voices were not told apart");
      held[contentHash] = { ...recording, named: { ...(recording.named ?? {}), [label]: personId } };
      await writeCatalogFile(this.heardPath, { schema_version: "1.0.0", recordings: held });
    });
  }

  private async unnameEverywhere(personId: string): Promise<void> {
    await withCatalogFile(this.heardPath, async () => {
      const held = await this.readHeard();
      let changed = false;
      for (const recording of Object.values(held)) {
        if (!recording.named) continue;
        const kept = Object.fromEntries(Object.entries(recording.named).filter(([, id]) => id !== personId));
        if (Object.keys(kept).length !== Object.keys(recording.named).length) { recording.named = kept; changed = true; }
      }
      if (changed) await writeCatalogFile(this.heardPath, { schema_version: "1.0.0", recordings: held });
    });
  }

  async heardRecordings(): Promise<HeardRecording[]> {
    return withCatalogFile(this.heardPath, async () => Object.values(await this.readHeard())
      .sort((a, b) => b.heardAt.localeCompare(a.heardAt) || a.path.localeCompare(b.path)));
  }

  private async readHeard(): Promise<Record<string, HeardRecording>> {
    try {
      const raw = JSON.parse(await readFile(this.heardPath, "utf8")) as { recordings?: Record<string, HeardRecording> };
      const out: Record<string, HeardRecording> = {};
      for (const [hash, recording] of Object.entries(raw.recordings ?? {})) {
        if (typeof recording?.path === "string" && typeof recording.model === "string" && Array.isArray(recording.voices)) {
          const named = recording.named && typeof recording.named === "object"
            ? Object.fromEntries(Object.entries(recording.named).filter(([, id]) => typeof id === "string")) : undefined;
          out[hash] = { ...recording, contentHash: hash, heardAt: typeof recording.heardAt === "string" ? recording.heardAt : "", ...(named ? { named } : {}) };
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  async namesFor(heard: HeardVoices, contentHash?: string): Promise<Map<string, VoiceName>> {
    const names = new Map<string, VoiceName>();

    const said = contentHash === undefined ? {} : (await withCatalogFile(this.heardPath, async () => (await this.readHeard())[contentHash]?.named)) ?? {};
    for (const [label, personId] of Object.entries(said)) {
      const person = await this.get(personId);
      if (person) names.set(label, { personId: person.personId, name: person.displayName, by: "person" });
    }
    const taken = new Set([...names.values()].map((value) => value.personId));
    const matches = await this.whoAre(heard.voices.map((voice) => ({ id: voice.label, embedding: voice.embedding })), heard.model);
    const people = new Map((await this.list()).map((person) => [person.personId, person.displayName] as const));
    for (const [label, found] of matches) {
      if (names.has(label) || found.state !== "suggested" || found.personId === null || taken.has(found.personId)) continue;
      const name = people.get(found.personId);
      if (name !== undefined) names.set(label, { personId: found.personId, name, by: "voice" });
    }
    return names;
  }

  private async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.path, "utf8")) as Partial<Document>;
      this.document = {
        schema_version: "1.0.0",
        people: Array.isArray(raw.people) ? raw.people.filter(isPerson) : [],
        voiceprints: Array.isArray(raw.voiceprints) ? raw.voiceprints.filter(isPrint) : [],
      };
    } catch {

      this.document = { ...EMPTY, people: [], voiceprints: [] };
    }
  }

  private async save(): Promise<void> {
    await writeCatalogFile(this.path, this.document);
  }

  async list(): Promise<Person[]> {
    return withCatalogFile(this.path, async () => {
      await this.load();

      return this.document.people.filter((p) => p.mergedInto === undefined).map(publicPerson);
    });
  }

  async get(personId: string): Promise<Person | null> {
    return withCatalogFile(this.path, async () => {
      await this.load();
      const person = this.findPerson(personId);
      return person ? publicPerson(person) : null;
    });
  }

  private findPerson(personId: string): Person | null {
    let person = this.document.people.find((p) => p.personId === personId) ?? null;

    for (let hops = 0; person?.mergedInto !== undefined && hops < 8; hops += 1) {
      person = this.document.people.find((p) => p.personId === person!.mergedInto) ?? null;
    }
    return person;
  }

  async upsert(input: { personId?: string; displayName: string; aliases?: string[]; handles?: string[]; notes?: string | null; expectedRevision?: string }, now = new Date()): Promise<Person> {
    return withCatalogFile(this.path, async () => {
      await this.load();
      const name = input.displayName.trim();
      if (name === "") throw new PeopleError("a person needs a name");
      const id = input.personId ?? `${slug(name)}-${createHash("sha256").update(`${name}${now.toISOString()}`).digest("hex").slice(0, 6)}`;
      const existing = this.document.people.find((p) => p.personId === id);
      checkPersonEdit(existing, input.expectedRevision);
      const person: Person = {
        personId: id,
        displayName: name,
        aliases: [...new Set(input.aliases ?? existing?.aliases ?? [])],
        handles: [...new Set(input.handles ?? existing?.handles ?? [])],
        voiceprintId: existing?.voiceprintId ?? null,
        notes: input.notes ?? existing?.notes ?? null,
        createdAt: existing?.createdAt ?? now.toISOString(),
      };
      this.document.people = [...this.document.people.filter((p) => p.personId !== id), person];
      await this.save();
      return publicPerson(person);
    });
  }

  async merge(fromId: string, intoId: string): Promise<Person> {
    return withCatalogFile(this.path, async () => {
      await this.load();
      if (fromId === intoId) throw new PeopleError("a person cannot be merged into themselves");
      const from = this.document.people.find((p) => p.personId === fromId);
      const into = this.document.people.find((p) => p.personId === intoId);
      if (!from || !into) throw new PeopleError("both people must exist to merge them");

      const merged: Person = {
        ...into,

        aliases: [...new Set([...into.aliases, ...from.aliases, from.displayName])].filter((a) => a !== into.displayName),
        handles: [...new Set([...into.handles, ...from.handles])],
        notes: [into.notes, from.notes].filter((n): n is string => n !== null && n.trim() !== "").join("\n") || null,
        voiceprintId: into.voiceprintId ?? from.voiceprintId,
      };
      this.document.voiceprints = this.document.voiceprints.map((v) => v.personId === fromId ? { ...v, personId: intoId } : v);
      this.document.people = this.document.people.map((p) =>
        p.personId === fromId ? { ...p, mergedInto: intoId } : p.personId === intoId ? merged : p);
      await this.save();
      return publicPerson(merged);
    });
  }

  async forget(personId: string, expectedRevision?: string): Promise<void> {
    return withCatalogFile(this.path, async () => {
      await this.load();
      checkPersonEdit(this.document.people.find(p => p.personId === personId), expectedRevision);
      this.document.people = this.document.people.filter((p) => p.personId !== personId);
      this.document.voiceprints = this.document.voiceprints.filter((v) => v.personId !== personId);
      await this.save();
    });
  }

  async forgetVoice(personId: string, expectedRevision?: string): Promise<void> {
    return withCatalogFile(this.path, async () => {
      await this.load();
      checkPersonEdit(this.document.people.find(p => p.personId === personId), expectedRevision);
      this.removeVoice(personId);
      await this.save();
    });
  }

  private removeVoice(personId: string): void {
    this.document.voiceprints = this.document.voiceprints.filter((v) => v.personId !== personId);
    this.document.people = this.document.people.map((p) => p.personId === personId ? { ...p, voiceprintId: null } : p);
  }

  async voiceprints(): Promise<Voiceprint[]> {
    return withCatalogFile(this.path, async () => {
      await this.load();
      return this.readVoiceprints();
    });
  }

  private readVoiceprints(): Voiceprint[] {
    return this.document.voiceprints.map((v) => ({
      voiceprintId: v.voiceprintId, personId: v.personId, model: v.model,
      enrolledAt: v.enrolledAt, samples: v.samples, vector: Float32Array.from(v.vector),
      sampledFrom: v.sampledFrom ?? [],
      verified: v.verified ?? false,
    }));
  }

  async enrolVoice(
    personId: string,
    embedding: readonly number[],
    model: string,
    now = new Date(),
    from?: { audioPath: string; startMs: number; endMs: number },
  ): Promise<Voiceprint> {
    return withCatalogFile(this.path, async () => {
      await this.load();
      const person = this.findPerson(personId);
      if (!person) throw new PeopleError("that person is not in this workspace");
      const held = this.readVoiceprints().find((v) => v.personId === person.personId) ?? null;
      const updated = enrol(held, embedding, model, now.toISOString(), {
        voiceprintId: held?.voiceprintId ?? `voice-${person.personId}`,
        personId: person.personId,
      }, from);
      this.document.voiceprints = [
        ...this.document.voiceprints.filter((v) => v.personId !== person.personId),
        { ...updated, vector: [...updated.vector] },
      ];
      this.document.people = this.document.people.map((p) =>
        p.personId === person.personId ? { ...p, voiceprintId: updated.voiceprintId } : p);
      await this.save();
      return updated;
    });
  }

  async markVoiceVerified(personId: string, isThem: boolean): Promise<Voiceprint> {
    return withCatalogFile(this.path, async () => {
      await this.load();
      const print = this.readVoiceprints().find((v) => v.personId === personId);
      if (!print) throw new PeopleError("that person has no enrolled voice to verify");
      if (!isThem) {
        this.removeVoice(personId);
        await this.save();

        await this.unnameEverywhere(personId);
        return { ...print, verified: false };
      }
      this.document.voiceprints = this.document.voiceprints.map((v) =>
        v.personId === personId ? { ...v, verified: true } : v);
      await this.save();
      return { ...print, verified: true };
    });
  }

  async byHandle(handle: string): Promise<Person | null> {
    const wanted = handle.trim().toLowerCase();
    if (wanted === "") return null;
    return withCatalogFile(this.path, async () => {
      await this.load();

      const all: Person[] = this.document.people;
      const found = all.find((person) => person.handles.some((h) => h.trim().toLowerCase() === wanted));
      if (!found) return null;
      if (found.mergedInto === undefined) return publicPerson(found);

      let at: Person | undefined = found;
      for (let step = 0; step < 16 && at?.mergedInto !== undefined; step += 1) {
        at = all.find((person) => person.personId === at?.mergedInto);
      }
      return publicPerson(at ?? found);
    });
  }

  async whoIs(embedding: readonly number[] | null, model: string | null): Promise<Match> {
    return match(embedding, await this.voiceprints(), model);
  }

  async whoAre(
    speakers: ReadonlyArray<{ id: string; embedding: readonly number[] | null }>,
    model: string | null,
  ): Promise<Map<string, Match>> {
    return matchRecording(speakers, await this.voiceprints(), model);
  }

  async mentionedIn(text: string): Promise<Array<{ personId: string; matched: string }>> {
    const people = await this.list();
    const found: Array<{ personId: string; matched: string }> = [];
    for (const person of people) {
      for (const name of [person.displayName, ...person.aliases]) {
        if (name.trim().length < 3) continue;
        const pattern = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
        if (pattern.test(text)) { found.push({ personId: person.personId, matched: name }); break; }
      }
    }
    return found;
  }
}

function isPerson(value: unknown): value is Person {
  const p = value as Partial<Person>;
  return typeof p?.personId === "string" && typeof p.displayName === "string" && Array.isArray(p.aliases);
}
function isPrint(value: unknown): value is StoredVoiceprint {
  const v = value as Partial<StoredVoiceprint>;
  return typeof v?.personId === "string" && Array.isArray(v.vector) && typeof v.model === "string";
}
