import { terms } from "./recall.js";
import { count } from "../plural.js";

export interface Subject {

  term: string;

  items: number;

  itemIds: string[];

  distinctiveness: number;
}

export interface SubjectLink {
  from: string;
  to: string;

  together: number;

  strength: number;
}

export interface Ontology {

  basis: "stated" | "inferred";
  subjects: Subject[];
  links: SubjectLink[];

  items: number;

  verdict: string;
}

export interface OntologyItem {
  id: string;
  text: string;

  heading?: string;
}

export const MIN_ONTOLOGY_ITEMS = 8;

export function minSubjectItems(items: number): number {
  return Math.max(3, Math.round(items * 0.005));
}

export const UBIQUITY = 0.6;

export function looksLikeAWord(term: string): boolean {
  if (term.length < 4) return false;

  if (/[._/]/.test(term)) return false;
  if (/\d/.test(term)) return false;
  return /^[a-z]+$/.test(term);
}

export function subjectsOf(items: readonly OntologyItem[], limit = 40): Subject[] {
  const seenIn = new Map<string, Set<string>>();

  const surfaces = new Map<string, Map<string, number>>();
  for (const item of items) {
    for (const word of item.text.toLowerCase().split(/[^a-z0-9_.-]+/)) {
      const trimmed = word.replace(/^[.-]+|[.-]+$/g, "");
      if (trimmed.length < 3) continue;
      for (const stemmed of terms(trimmed)) {
        const counts = surfaces.get(stemmed) ?? new Map<string, number>();
        counts.set(trimmed, (counts.get(trimmed) ?? 0) + 1);
        surfaces.set(stemmed, counts);
      }
    }
    for (const term of terms(item.text)) {
      const held = seenIn.get(term) ?? new Set<string>();
      held.add(item.id);
      seenIn.set(term, held);
    }
  }

  const surfaceOf = (stem: string): string => {
    const counts = surfaces.get(stem);
    if (!counts) return stem;
    let best = stem;
    let most = 0;

    for (const [word, n] of counts) {
      if (n > most || (n === most && word.length < best.length)) {
        best = word;
        most = n;
      }
    }
    return best;
  };
  const floor = minSubjectItems(items.length);
  const ceiling = Math.max(floor, Math.floor(items.length * UBIQUITY));
  const subjects: Subject[] = [];
  for (const [term, ids] of seenIn) {
    if (!looksLikeAWord(term)) continue;
    if (ids.size < floor || ids.size > ceiling) continue;
    subjects.push({
      term: surfaceOf(term),
      items: ids.size,
      itemIds: [...ids].sort(),
      distinctiveness: Number((1 - (ids.size - 1) / Math.max(1, items.length - 1)).toFixed(3)),
    });
  }

  const byTerm = new Map(subjects.map((s) => [s.term, new Set(s.itemIds)]));
  const n = Math.max(1, items.length);
  const affinity = new Map<string, number>();
  for (let i = 0; i < subjects.length; i++) {
    for (let j = i + 1; j < subjects.length; j++) {
      const a = subjects[i]!;
      const b = subjects[j]!;
      const bIds = byTerm.get(b.term)!;
      let both = 0;
      for (const id of byTerm.get(a.term)!) if (bIds.has(id)) both++;
      if (both < floor) continue;

      const pmi = Math.log((both / n) / ((a.items / n) * (b.items / n)));
      const score = pmi * Math.log(1 + both);
      if (score > (affinity.get(a.term) ?? -Infinity)) affinity.set(a.term, score);
      if (score > (affinity.get(b.term) ?? -Infinity)) affinity.set(b.term, score);
    }
  }
  return subjects

    .filter((s) => (affinity.get(s.term) ?? -Infinity) > 0)
    .sort(
      (a, b) =>
        (affinity.get(b.term) ?? 0) - (affinity.get(a.term) ?? 0) ||
        b.items - a.items ||
        a.term.localeCompare(b.term),
    )
    .slice(0, limit);
}

export function linksOf(subjects: readonly Subject[], minimumStrength = 0.5): SubjectLink[] {

  const held = subjects.map((subject) => new Set(subject.itemIds));
  return linkedBy(subjects, (i, j) => {
    let together = 0;
    for (const id of subjects[i]!.itemIds) if (held[j]!.has(id)) together += 1;
    return together;
  }, minimumStrength);
}

function linkedBy(subjects: readonly Subject[], shared: (i: number, j: number) => number, minimumStrength = 0.5): SubjectLink[] {
  const links: SubjectLink[] = [];
  for (let i = 0; i < subjects.length; i++) {
    for (let j = i + 1; j < subjects.length; j++) {
      const a = subjects[i]!;
      const b = subjects[j]!;
      const together = shared(i, j);
      if (together === 0) continue;
      const strength = together / Math.min(a.items, b.items);
      if (strength < minimumStrength) continue;
      links.push({ from: a.term, to: b.term, together, strength: Number(strength.toFixed(3)) });
    }
  }
  return links.sort((x, y) => y.strength - x.strength || y.together - x.together || x.from.localeCompare(y.from));
}

export function headingSubjects(items: readonly OntologyItem[], limit = 40): Subject[] {
  const byHeading = new Map<string, Set<string>>();
  for (const item of items) {
    const heading = item.heading?.trim();
    if (!heading) continue;
    byHeading.set(heading, (byHeading.get(heading) ?? new Set<string>()).add(item.id));
  }
  const subjects: Subject[] = [];
  for (const [heading, ids] of byHeading) {
    if (ids.size < MIN_HEADING_ITEMS) continue;
    subjects.push({
      term: heading,
      items: ids.size,
      itemIds: [...ids].sort(),
      distinctiveness: Number((1 - (ids.size - 1) / Math.max(1, items.length - 1)).toFixed(3)),
    });
  }
  return subjects
    .sort((a, b) => b.items - a.items || a.term.localeCompare(b.term))
    .slice(0, limit);
}

export const MIN_HEADING_ITEMS = 2;

export function ontologyOf(items: readonly OntologyItem[]): Ontology {
  if (items.length < MIN_ONTOLOGY_ITEMS) return tooFew(items.length);

  const stated = headingSubjects(items);
  const subjects = stated.length > 0 ? stated : subjectsOf(items);
  return described(items.length, stated.length > 0, subjects, linksOf(subjects));
}

function tooFew(items: number): Ontology {
  return {
    basis: "inferred",
    subjects: [],
    links: [],
    items,
    verdict:
      `${count(items, "item")} stored, against the ${MIN_ONTOLOGY_ITEMS} needed before a corpus ` +
      "has a shape worth describing. Term statistics over a handful of documents describe the longest one.",
  };
}

function described(items: number, headed: boolean, subjects: Subject[], links: SubjectLink[]): Ontology {
  if (subjects.length === 0) {
    return {
      basis: "inferred",
      subjects,
      links,
      items,

      verdict:
        `${count(items, "item")} stored, and no term recurs across some of them without ` +
        "appearing in nearly all. Nothing here separates one subject from another yet.",
    };
  }

  const floorHere = minSubjectItems(items);
  const thin = (subjects[0]?.items ?? 0) <= floorHere;
  const median = subjects[0]?.items ?? 0;
  return {
    basis: headed ? "stated" : "inferred",
    subjects,
    links,
    items,

    verdict: headed
      ? `${count(subjects.length, "section")} across ${count(items, "item")}` +
        (links.length > 0 ? `, ${count(links.length, "connection")}` : "") +
        ", as the documents name them themselves."
      : `${count(subjects.length, "subject")} across ${count(items, "item")}, ` +
        `${count(links.length, "connection")}.` +
        (thin
          ? ` The ones ranked highest rest on ${count(median, "item")} each, which is the fewest this ` +
            "will report — read them as suggestions rather than as the shape of the corpus."
          : ""),
  };
}

interface Member {
  id: string;
  text: string;

  heading: string | undefined;

  stems: Int32Array;

  seen: number;

  rank: number;
}

export class OntologyTally {

  passagesRead = 0;
  private readonly members = new Map<string, Member>();

  private order: Member[] = [];
  private readonly stemNumbers = new Map<string, number>();
  private readonly stems: string[] = [];

  private holders = new Int32Array(1024);

  private readonly spellings: Array<Map<string, number>> = [];

  private readonly stemOfWord = new Map<string, string | null>();
  private readonly headings = new Map<string, string[]>();

  private readonly repeated = new Set<string>();
  private updates = 0;

  private last: Ontology | null = null;

  update(items: readonly OntologyItem[]): Ontology {
    if (items.length < MIN_ONTOLOGY_ITEMS) return ontologyOf(items);
    this.updates += 1;
    const added: Member[] = [];
    let removed = false;
    for (const item of items) {
      const heading = item.heading?.trim() || undefined;
      const held = this.members.get(item.id);
      if (held !== undefined) {

        if (held.seen === this.updates) return this.clear(items);
        if (held.text === item.text && held.heading === heading) {
          held.seen = this.updates;
          continue;
        }
        this.remove(held);
        removed = true;
      }
      added.push(this.add(item.id, item.text, heading));
    }
    for (const member of this.members.values()) {
      if (member.seen === this.updates) continue;
      this.remove(member);
      removed = true;
    }
    if (added.length === 0 && !removed && this.last !== null) return this.last;
    if (added.length > 0 || removed) this.reorder(added, removed);
    this.last = null;
    let ordered = false;
    const stated = this.statedSubjects();
    if (stated === null) return ontologyOf(items);
    let subjects: Subject[];
    let links: SubjectLink[];
    if (stated.length > 0) {
      subjects = stated;
      links = linksOf(stated);
    } else {
      const inferred = this.inferredSubjects(items, () => { ordered = true; });
      subjects = inferred.subjects;
      links = inferred.links;
    }
    const ontology = described(items.length, stated.length > 0, subjects, links);
    if (!ordered) this.last = ontology;
    return ontology;
  }

  private clear(items: readonly OntologyItem[]): Ontology {
    this.members.clear();
    this.order = [];
    this.holders.fill(0);
    for (const spellings of this.spellings) spellings.clear();
    this.headings.clear();
    this.repeated.clear();
    this.last = null;
    return ontologyOf(items);
  }

  private statedSubjects(): Subject[] | null {
    const items = this.members.size;
    const subjects: Subject[] = [...this.repeated].map((heading) => {
      const ids = this.headings.get(heading)!;
      return {
        term: heading,
        items: ids.length,
        itemIds: [...ids].sort(),
        distinctiveness: Number((1 - (ids.length - 1) / Math.max(1, items - 1)).toFixed(3)),
      };
    });
    const order = (a: Subject, b: Subject): number => b.items - a.items || a.term.localeCompare(b.term);
    subjects.sort(order);
    for (let at = 1; at < subjects.length; at += 1) if (order(subjects[at - 1]!, subjects[at]!) === 0) return null;
    return subjects.slice(0, 40);
  }

  private inferredSubjects(items: readonly OntologyItem[], readOrder: () => void): { subjects: Subject[]; links: SubjectLink[] } {
    const count = this.members.size;
    const floor = minSubjectItems(count);
    const ceiling = Math.max(floor, Math.floor(count * UBIQUITY));
    const chosen: number[] = [];
    for (let number = 0; number < this.stems.length; number += 1) {
      const held = this.holders[number]!;
      if (held >= floor && held <= ceiling) chosen.push(number);
    }
    const row = new Int32Array(this.stems.length).fill(-1);
    chosen.forEach((number, at) => { row[number] = at; });
    const width = (this.order.length + 31) >> 5;
    const bits = chosen.map(() => new Uint32Array(width));
    for (const member of this.order) {
      const stems = member.stems;
      for (let at = 0; at < stems.length; at += 1) {
        const which = row[stems[at]!]!;
        if (which < 0) continue;
        const own = bits[which]!;
        own[member.rank >> 5] = own[member.rank >> 5]! | (1 << (member.rank & 31));
      }
    }
    const subjects: Subject[] = chosen.map((number, at) => {
      const itemIds: string[] = [];
      const own = bits[at]!;
      for (let word = 0; word < own.length; word += 1) {
        for (let left = own[word]!; left !== 0; left &= left - 1) {
          itemIds.push(this.order[(word << 5) + 31 - Math.clz32(left & -left)]!.id);
        }
      }
      return {
        term: this.spelled(number, items, readOrder),
        items: itemIds.length,
        itemIds,
        distinctiveness: Number((1 - (itemIds.length - 1) / Math.max(1, count - 1)).toFixed(3)),
      };
    });
    const bitsOf = new Map(subjects.map((subject, at) => [subject, bits[at]!]));
    const shared = (a: Subject, b: Subject): number => {
      const x = bitsOf.get(a)!;
      const y = bitsOf.get(b)!;
      let both = 0;
      for (let word = 0; word < x.length; word += 1) {
        let v = x[word]! & y[word]!;
        v -= (v >>> 1) & 0x55555555;
        v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
        both += (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
      }
      return both;
    };

    const n = Math.max(1, count);
    const affinity = new Map<string, number>();
    for (let i = 0; i < subjects.length; i++) {
      for (let j = i + 1; j < subjects.length; j++) {
        const a = subjects[i]!;
        const b = subjects[j]!;
        const both = shared(a, b);
        if (both < floor) continue;
        const pmi = Math.log((both / n) / ((a.items / n) * (b.items / n)));
        const score = pmi * Math.log(1 + both);
        if (score > (affinity.get(a.term) ?? -Infinity)) affinity.set(a.term, score);
        if (score > (affinity.get(b.term) ?? -Infinity)) affinity.set(b.term, score);
      }
    }
    const ranked = subjects
      .filter((s) => (affinity.get(s.term) ?? -Infinity) > 0)
      .sort(
        (a, b) =>
          (affinity.get(b.term) ?? 0) - (affinity.get(a.term) ?? 0) ||
          b.items - a.items ||
          a.term.localeCompare(b.term),
      )
      .slice(0, 40);
    return { subjects: ranked, links: linkedBy(ranked, (i, j) => shared(ranked[i]!, ranked[j]!)) };
  }

  private spelled(number: number, items: readonly OntologyItem[], readOrder: () => void): string {
    let most = 0;
    let shortest = Infinity;
    let tied: string[] = [];
    for (const [word, n] of this.spellings[number]!) {
      if (n > most || (n === most && word.length < shortest)) {
        most = n;
        shortest = word.length;
        tied = [word];
      } else if (n === most && word.length === shortest) {
        tied.push(word);
      }
    }
    if (tied.length === 0) return this.stems[number]!;
    if (tied.length === 1) return tied[0]!;
    readOrder();
    const candidates = new Set(tied);
    for (const item of items) {
      const member = this.members.get(item.id);
      if (member === undefined || !member.stems.includes(number)) continue;
      for (const word of item.text.toLowerCase().split(/[^a-z0-9_.-]+/)) {
        const trimmed = trimWord(word);
        if (candidates.has(trimmed)) return trimmed;
      }
    }
    return tied[0]!;
  }

  private add(id: string, text: string, heading: string | undefined): Member {
    this.passagesRead += 1;
    const held = new Set<number>();
    this.read(text, (number, word) => {
      held.add(number);
      const spellings = this.spellings[number]!;
      const n = spellings.get(word);

      if (n === undefined) spellings.set(copied(word), 1);
      else spellings.set(word, n + 1);
    });
    const stems = Int32Array.from(held);
    for (const number of stems) this.holders[number] = this.holders[number]! + 1;
    if (heading !== undefined) {
      const ids = this.headings.get(heading) ?? [];
      ids.push(id);
      this.headings.set(heading, ids);
      if (ids.length >= MIN_HEADING_ITEMS) this.repeated.add(heading);
    }
    const member: Member = { id, text, heading, stems, seen: this.updates, rank: -1 };
    this.members.set(id, member);
    return member;
  }

  private remove(member: Member): void {
    this.members.delete(member.id);
    for (const number of member.stems) this.holders[number] = this.holders[number]! - 1;
    this.read(member.text, (number, word) => {
      const spellings = this.spellings[number]!;
      const left = (spellings.get(word) ?? 0) - 1;
      if (left > 0) spellings.set(word, left);
      else spellings.delete(word);
    });
    if (member.heading !== undefined) {
      const ids = this.headings.get(member.heading)!;
      ids.splice(ids.indexOf(member.id), 1);
      if (ids.length < MIN_HEADING_ITEMS) this.repeated.delete(member.heading);
      if (ids.length === 0) this.headings.delete(member.heading);
    }
  }

  private reorder(added: Member[], removed: boolean): void {
    const kept = removed ? this.order.filter((member) => this.members.get(member.id) === member) : this.order;
    added.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const order: Member[] = [];
    let i = 0;
    let j = 0;
    while (i < kept.length || j < added.length) {
      order.push(j >= added.length || (i < kept.length && kept[i]!.id < added[j]!.id) ? kept[i++]! : added[j++]!);
    }
    order.forEach((member, rank) => { member.rank = rank; });
    this.order = order;
  }

  private read(text: string, visit: (number: number, word: string) => void): void {
    for (const word of text.toLowerCase().split(/[^a-z0-9_.-]+/)) {
      if (word.length < 4) continue;
      const trimmed = trimWord(word);
      if (trimmed.length < 4 || !/^[a-z]+$/.test(trimmed)) continue;
      let stem = this.stemOfWord.get(trimmed);
      if (stem === undefined) {
        const [only] = terms(trimmed);
        stem = only !== undefined && looksLikeAWord(only) ? copied(only) : null;
        this.stemOfWord.set(copied(trimmed), stem);
      }
      if (stem === null) continue;
      let number = this.stemNumbers.get(stem);
      if (number === undefined) {
        number = this.stems.length;
        this.stemNumbers.set(stem, number);
        this.stems.push(stem);
        this.spellings.push(new Map());
        if (number >= this.holders.length) {
          const grown = new Int32Array(this.holders.length * 2);
          grown.set(this.holders);
          this.holders = grown;
        }
      }
      visit(number, trimmed);
    }
  }
}

function trimWord(word: string): string {
  const first = word.charCodeAt(0);
  const last = word.charCodeAt(word.length - 1);
  return first === 46 || first === 45 || last === 46 || last === 45 ? word.replace(/^[.-]+|[.-]+$/g, "") : word;
}

function copied(text: string): string {
  return Buffer.from(text, "latin1").toString("latin1");
}

export function renderOntology(ontology: Ontology, limit = 12): string {
  if (ontology.subjects.length === 0) return ontology.verdict;
  const lines = [ontology.verdict, ""];
  for (const subject of ontology.subjects.slice(0, limit)) {
    const related = ontology.links
      .filter((l) => l.from === subject.term || l.to === subject.term)
      .slice(0, 4)
      .map((l) => (l.from === subject.term ? l.to : l.from));
    const withWhat = related.length > 0 ? ` — with ${related.join(", ")}` : "";
    lines.push(`  ${subject.term}: ${count(subject.items, "item")}${withWhat}`);
  }
  return lines.join("\n");
}
