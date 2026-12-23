/**
 * Who a message is for, when `@` can mean two different things.
 *
 * `@slide_maker` names an **agent**: something with a persona, accumulated skills, and a memory of what
 * it has done before. `@opal5` names a **model**: the bare thing, run with nothing around it.
 *
 * One sigil, two namespaces, and the difference is not cosmetic. Addressing an agent hands work to
 * something that has been shaped for it and carries whatever authority that agent was given. Addressing
 * a model goes around all of that. A reader has to be able to tell which one they are about to do, and
 * the runtime must never decide it for them.
 *
 * Collisions are rare — almost nobody names an agent after a model — so they are resolved rather than
 * refused, and an explicit prefix exists for the case where somebody does:
 *
 * - `@name` resolves to an **agent** first, then a local model, then a remote one. An agent is
 *   something the user deliberately named; a model name arrives from a vendor. Where the two clash,
 *   the deliberate one wins, and the composer says which was chosen.
 * - `@agent:`, `@local:` and `@api:` address one namespace only, for the rare case where the default
 *   is not what was meant.
 * - A name in neither is **left in the message**. The author meant something by it, and deleting it
 *   changes what they said.
 *
 * An earlier version refused to resolve a collision and refused to let an agent take a model's name.
 * Both were friction paid by everyone to prevent something that happens to almost nobody, and the
 * refusal arrived at the moment of typing rather than the moment of confusion.
 */

import { t as tt } from "./i18n.js";
export type TargetKind = "agent" | "model";

export interface AddressTarget {
  kind: TargetKind;
  /** The stable id to route to. */
  id: string;
  /** What to show a reader. */
  displayName: string;
  /** Where it runs, which is what decides whether choosing it spends money. */
  source: Source;
}

export interface Addressable {
  id: string;
  displayName: string;
  kind: TargetKind;
  /** Where it runs. `@local:` and `@api:` select on this; agents are always "agent". */
  source: Source;
}

export type Source = "agent" | "local" | "remote" | "workspace";

export class AddressingError extends Error {}

/** An optional namespace, then the name. `@api:opal5` and `@opal5` are both addresses. */
const ADDRESS = /^@(?:(agent|local|api):)?([A-Za-z0-9_.:/-]+?)(?=$|[\s,])\s*([\s\S]*)$/;

/** Which sources a prefix admits. Absent means all of them, in the preference order below. */
const NAMESPACE: Record<string, readonly Source[]> = {
  agent: ["agent"],
  local: ["local"],
  api: ["remote"],
};

/**
 * Preference when a bare name matches more than one thing.
 *
 * An agent first, because somebody chose that name deliberately and a model's name arrives from a
 * vendor. Then local over remote, because the free one that works offline is the safer default to land
 * on when nobody said which.
 */
const PREFERENCE: readonly Source[] = ["workspace", "agent", "local", "remote"];

export type Resolution =
  | {
      status: "addressed";
      target: AddressTarget;
      body: string;
      /** Others of the same name, so the composer can offer them without blocking on the choice. */
      alsoNamed: readonly AddressTarget[];
    }
  | { status: "unaddressed"; body: string }
  | { status: "unknown"; name: string; body: string };

/**
 * Resolve a leading address against everything that can be addressed.
 *
 * Comparison is case-insensitive on the display name and exact on the id, because people type names as
 * they read them and ids are machine-chosen. A name matching more than one thing is reported as
 * ambiguous with its candidates, so a caller can show them rather than inventing a winner.
 */
export function resolveAddress(text: string, addressable: readonly Addressable[]): Resolution {
  const trimmed = text.trim();
  const match = ADDRESS.exec(trimmed);
  if (!match) return { status: "unaddressed", body: trimmed };

  const prefix = match[1];
  const name = match[2] ?? "";
  const body = (match[3] ?? "").trim();

  // Workspace identities are opaque; their exact IDs may contain legacy namespace prefixes.
  const wholeName = prefix ? `${prefix}:${name}` : name;
  const workspace = addressable.filter(candidate => candidate.source === "workspace");
  if (workspace.length) {
    const exact = workspace.find(candidate => candidate.id === wholeName);
    const named = workspace.filter(candidate => candidate.displayName.toLowerCase() === wholeName.toLowerCase());
    const chosen = exact ?? (named.length === 1 ? named[0] : undefined);
    if (chosen && body) return { status: "addressed", target: asTarget(chosen), body, alsoNamed: [] };
    if (!chosen && named.length > 1) return { status: "unknown", name: wholeName, body: trimmed };
  }

  const allowed = prefix ? NAMESPACE[prefix] : undefined;
  const named = addressable.filter(
    (a) => a.id === name || a.displayName.toLowerCase() === name.toLowerCase(),
  );
  const hits = allowed ? named.filter((a) => allowed.includes(a.source)) : named;

  if (hits.length === 0) {
    /*
     * `@remote:chat-k3` — a configured provider and one of the other models its key reaches. The menu
     * lists one model per provider, so the rest had no address; the daemon accepts the pair, and so
     * does this, when the part before the colon is a remote provider it knows.
     */
    const cut = name.indexOf(":");
    const providerName = cut > 0 ? name.slice(0, cut) : "";
    const model = cut > 0 ? name.slice(cut + 1) : "";
    const provider = providerName && model
      ? addressable.find((a) => a.source === "remote" && ((a as { provider?: string }).provider === providerName || a.id === providerName || a.displayName.toLowerCase() === providerName.toLowerCase()))
      : undefined;
    if (provider && !allowed?.includes("local")) {
      if (!body) return { status: "unknown", name, body: trimmed };
      return { status: "addressed", target: { kind: "model", id: name, displayName: name, source: "remote" }, body, alsoNamed: [] };
    }
    // The whole message is returned, address included. An unknown name is more likely a typo, or a
    // person the reader meant, than an instruction to drop a word.
    return { status: "unknown", name: prefix ? `${prefix}:${name}` : name, body: trimmed };
  }
  if (!body) {
    // Naming something and saying nothing is an address with no request in it.
    return { status: "unknown", name, body: trimmed };
  }

  // Resolved rather than refused. A collision is rare enough that making everybody stop and
  // disambiguate costs more than occasionally picking the wrong one — and the composer says which was
  // picked before the message is sent, with the alternatives to hand.
  const chosen =
    [...hits].sort((a, b) => PREFERENCE.indexOf(a.source) - PREFERENCE.indexOf(b.source))[0]!;
  return {
    status: "addressed",
    target: asTarget(chosen),
    body,
    alsoNamed: hits.filter((h) => h !== chosen).map(asTarget),
  };
}

function asTarget(a: Addressable): AddressTarget {
  return { kind: a.kind, id: a.id, displayName: a.displayName, source: a.source };
}

/**
 * What the composer should say about where a message is going.
 *
 * The distinction between an agent and a model is stated in the sentence rather than left to a badge,
 * because it changes what will happen: an agent brings its skills and its history, a model brings
 * nothing. Somebody about to send work to a bare model should be told that is what they are doing.
 */
export function addressHint(resolution: Resolution, routedTo: string | null, chosen: string | null = null): string {
  switch (resolution.status) {
    case "addressed": {
      const t = resolution.target;
      if (t.source === "workspace") return tt("chat.toInThisConversation", { displayName: t.displayName });
      // `@cheap` is an instruction, not a destination. Described as a local model it read "running
      // here — no agent, no skills", which is a claim about a model that does not exist and says
      // nothing about the choice actually being made.
      if (t.id === "cheap") {
        return tt("chat.theRuntimeWillPickThe");
      }
      if (t.id === "fast") {
        return (
          tt("chat.theRuntimeWillPickWhichever") +
          tt("chat.whichItChoseAModel")
        );
      }
      const base =
        t.kind === "agent"
          ? tt("chat.toWithItsSkillsAnd", { displayName: t.displayName })
          : t.source === "local"
            ? tt("chat.straightToRunningHereNo", { displayName: t.displayName })
            : tt("chat.straightToOnAnotherServer", { displayName: t.displayName });
      if (resolution.alsoNamed.length === 0) return base;
      // The alternatives are offered, not demanded. Somebody who meant the other one can say so with a
      // prefix; somebody who meant this one reads a sentence and carries on.
      const others = resolution.alsoNamed
        .map((o) => `@${o.source === "agent" ? "agent" : o.source === "local" ? "local" : "api"}:${o.displayName}`)
        .join(", ");
      return tt("chat.alsoNamed", { base, others });
    }
    case "unknown":
      return tt("chat.nothingIsNamedSoIt", { name: resolution.name });
    case "unaddressed":
      /*
       * A model picked from the line below is a decision, and it wins here.
       *
       * This read "Sending to the default model. Use @ to pick a specific one." directly above a line
       * reading "Will run on base3.8:27b-mlx." — two sentences in one box disagreeing about where the
       * message went, at the moment somebody was about to send it. The submitted form already carried
       * the picked model, so the hint was also the only one of the three that was wrong; and it
       * advised using `@` to do the thing the person had just done by clicking.
       *
       * Nothing is repeated. The line below names the model, so this says what a pick *means* — that
       * the sentence is not being read for a destination any more — and leaves the name to it.
       */
      if (chosen) return tt("chat.goingWhereTheLineBelow");
      // Not addressing anyone is the normal way to use this, so it must not read as a fault.
      // This fired the moment anybody typed an ordinary sentence, told them to name "someone"
      // when the @ list holds models rather than people, and was simply wrong — the message sent.
      //
      // The same sentence lived in `composerHint`, which was imported and never called: a second copy
      // of this line, fixed once and left to drift, since deleted.
      return routedTo
        ? tt("chat.sendingToWhichMatchesThis", { routedTo })
        : tt("chat.sendingToTheDefaultModel");
  }
}

/**
 * Whether a new agent may take this name.
 *
 * Only another agent's name is refused. Taking a model's name is allowed: `@name` will prefer the agent
 * and `@api:name` still reaches the model, so the collision costs a prefix in a rare case rather than a
 * refusal in every case. Blocking it was friction charged to everyone to prevent something almost
 * nobody does.
 */
export function nameAvailable(
  name: string,
  existing: readonly Addressable[],
): { ok: true; note?: string } | { ok: false; because: string } {
  const trimmed = name.trim();
  if (!/^[A-Za-z0-9_.-]+$/.test(trimmed)) {
    return {
      ok: false,
      because: "A name may only contain letters, digits, and _ . or -, so that @ can find its end.",
    };
  }
  if (NAMESPACE[trimmed.toLowerCase()] !== undefined) {
    return { ok: false, because: `"${trimmed}" is a prefix @ already uses, so @${trimmed}: would be unreadable.` };
  }
  const agentClash = existing.find(
    (a) => a.source === "agent" && (a.displayName.toLowerCase() === trimmed.toLowerCase() || a.id === trimmed),
  );
  if (agentClash) return { ok: false, because: `"${trimmed}" is already an agent.` };

  const modelClash = existing.find((a) => a.displayName.toLowerCase() === trimmed.toLowerCase());
  if (modelClash) {
    // Allowed, and said out loud, so nobody discovers it later from behaviour.
    return {
      ok: true,
      note: `A model is also called "${trimmed}". @${trimmed} will reach your agent; @${modelClash.source === "local" ? "local" : "api"}:${trimmed} reaches the model.`,
    };
  }
  return { ok: true };
}

/**
 * Every address in a message, not only the leading one.
 *
 * Agents address each other in the body of what they write — "ask @auditor to check this" — and a
 * conversation where only the first word can name somebody is not a conversation. These are mentions
 * rather than routing: the leading address decides who acts, and the rest are references a reader (and
 * a transcript) should be able to follow.
 */
export function mentionsIn(text: string, addressable: readonly Addressable[]): AddressTarget[] {
  const found = new Map<string, AddressTarget>();
  for (const match of text.matchAll(/@([A-Za-z0-9_.:-]+)/g)) {
    const name = match[1] ?? "";
    const hits = addressable.filter(
      (a) => a.id === name || a.displayName.toLowerCase() === name.toLowerCase(),
    );
    // An ambiguous mention is not linked to anything. Picking one would put a name in a transcript
    // pointing at something the author may not have meant.
    if (hits.length === 1) found.set(hits[0]!.id, asTarget(hits[0]!));
  }
  return [...found.values()];
}
