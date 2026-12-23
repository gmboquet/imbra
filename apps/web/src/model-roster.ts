/**
 * Which model plays which part on the machine this workbench is talking to.
 *
 * The Settings panel already lists what the local runtime happens to serve. That is not the same
 * question. Most of what this platform needs is served by things the local runtime has never heard
 * of — a directory a trainer opens, a Python package that reads documents — so a list of what ollama
 * has cannot tell a machine that can read a scanned map from one that cannot.
 *
 * **Three answers, not two.** A role is filled, or nothing fills it, or nobody could check. The third
 * is real and common: the runtime was not answering when the workbench asked. Rendering it as "not
 * filled" would send somebody to re-download a model they already have.
 */

import { t } from "./i18n.js";
export type RoleAvailability = "filled" | "empty" | "unknown";

export interface RosterRole {
  role: string;
  model: string | null;
  servedBy: string;
  path: string | null;
  revision: string | null;
  why: string | null;
  /** The interpreter that runs it, for a model a Python package opens. */
  python: string | null;
  availability: RoleAvailability;
  because: string | null;
}

export interface ModelRoster {
  roles: RosterRole[];
  says: string;
  /** Where the declaration was read from, so somebody can go and edit it. */
  path: string | null;
  because: string | null;
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;

/**
 * Read the roster off the session, tolerating a daemon that does not send one.
 *
 * An older daemon publishes nothing here, and that is not an error: it is a workbench that cannot
 * say what its machine serves. Returning an empty roster with a sentence saying so is the honest
 * rendering, and is different from a roster that came back with every role empty.
 */
export function readModelRoster(value: unknown): ModelRoster {
  if (typeof value !== "object" || value === null) {
    return {
      roles: [], says: "This workspace does not report which models serve which part.",
      path: null,
      because: "The daemon sent no roster. It may predate the roster, which is not the same as having no models.",
    };
  }
  const source = value as Record<string, unknown>;
  const rows = Array.isArray(source["entries"]) ? (source["entries"] as unknown[]) : [];
  const roles: RosterRole[] = [];
  for (const raw of rows) {
    if (typeof raw !== "object" || raw === null) continue;
    const row = raw as Record<string, unknown>;
    const role = text(row["role"]);
    if (role === null) continue;
    roles.push({
      role,
      model: text(row["model"]),
      servedBy: text(row["served_by"]) ?? "unknown",
      path: text(row["path"]),
      revision: text(row["revision"]),
      why: text(row["why"]),
      python: text(row["python"]),
      // `null` on the wire means nobody checked, and it must not collapse into `false`.
      availability: row["available"] === true ? "filled" : row["available"] === false ? "empty" : "unknown",
      because: text(row["because"]),
    });
  }
  return {
    roles,
    says: text(source["says"]) ?? `${roles.length} roles declared.`,
    path: text(source["path"]),
    because: text(source["because"]),
  };
}

/** What a reader should do about a role, which is different for each of the three states. */
export function roleAdvice(role: RosterRole): string {
  if (role.availability === "filled") return role.because ?? t("settings.serving");
  if (role.availability === "unknown") {
    return role.because ?? t("settings.nobodyCouldCheckThisOne");
  }
  if (role.model === null) {
    return t("settings.nothingIsDeclaredForThis");
  }
  return role.because ?? t("settings.isDeclaredAndIsNot", { model: role.model });
}

/** Roles in the order somebody reads them: what is broken first, then what works. */
export function orderRoles(roles: readonly RosterRole[]): RosterRole[] {
  const rank: Record<RoleAvailability, number> = { empty: 0, unknown: 1, filled: 2 };
  return [...roles].sort((a, b) => rank[a.availability] - rank[b.availability] || a.role.localeCompare(b.role));
}

/** How much of the platform this machine can actually run. */
export function rosterSummary(roster: ModelRoster): { filled: number; empty: number; unknown: number; total: number } {
  const count = (state: RoleAvailability): number => roster.roles.filter((r) => r.availability === state).length;
  return { filled: count("filled"), empty: count("empty"), unknown: count("unknown"), total: roster.roles.length };
}

/**
 * The part each role plays, in words.
 *
 * The daemon names roles as identifiers, and `document_ocr` on a screen is the runtime talking to itself.
 * A role this client has no words for is shown as the daemon spells it, because a newer daemon's role is
 * still worth seeing.
 */
const ROLE_WORDS: Record<string, string> = {
  text: t("settings.writingAndReasoning"),
  vision: t("settings.describingPictures"),
  embedding: t("settings.findingPassagesByMeaning"),
  document_ocr: t("settings.readingScannedPages"),
  document_structure: t("settings.tablesAndReadingOrder"),
  speech: t("settings.transcribingRecordings"),
  fine_tune_base: t("settings.baseForTraining"),
  image_generation: t("settings.makingPictures"),
};

export function roleName(role: string): string {
  return ROLE_WORDS[role] ?? role;
}

/** What each state is called on the row, next to the reason. */
export function availabilityName(state: RoleAvailability): string {
  return state === "filled" ? t("settings.ready") : state === "empty" ? t("settings.notAvailable") : t("settings.notCheckedYet");
}

/**
 * The picture models a message can be addressed to.
 *
 * Only the ones the daemon found ready. One still being checked is left out until the next read says,
 * which is seconds; one declared and broken is left out for good, because offering it would let
 * somebody write a whole prompt for a model that is missing a shard.
 */
export function pictureModels(roster: ModelRoster): string[] {
  return roster.roles.flatMap((role) =>
    role.role === "image_generation" && role.availability === "filled" && role.model !== null ? [role.model] : []);
}
