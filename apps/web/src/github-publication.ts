import type { GitHubConnection, GitHubStatus } from "./code-project-state.js";
import { t } from "./i18n.js";

export interface PublicationInput { branch: string; title: string; body: string }
export interface PublicationReview extends PublicationInput {
  schema: "imbra.github-publication/1"; id: string; repository: string; base: string; head: string;
  expectedBase: string; expectedBranch: string | null; paths: string[]; patch: string; createdAt: string;
  state: "prepared" | "publishing" | "uncertain" | "published";
  pullRequest?: { number: number; url: string; head: string; base: string; draft: boolean };
}
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const string = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const sha = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{40}$/.test(v);
const invalid = (): never => { throw new Error(t("teamrun.publicationInvalid")); };
export function publicationBranch(v: unknown): string {
  if (!string(v, 200) || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(v) || v.includes("..") ||
      v.split("/").some(p => !p || p.startsWith(".") || p.endsWith(".") || p.endsWith(".lock"))) throw new Error(t("teamrun.publicationBranchInvalid"));
  return v;
}
export function publicationInput(v: PublicationInput, connection: GitHubConnection): PublicationInput {
  const branch = publicationBranch(v.branch);
  if (branch === connection.defaultBranch || !string(v.title, 200) || !v.title.trim() || !string(v.body, 20000)) throw new Error(t("teamrun.publicationInputInvalid"));
  return { branch, title: v.title.trim(), body: v.body };
}
export function readPublication(v: unknown, connection: GitHubConnection): PublicationReview {
  if (!object(v) || v["schema"] !== "imbra.github-publication/1" || !string(v["id"], 36) || !/^[a-f0-9-]{36}$/.test(v["id"]) ||
      v["repository"] !== connection.repository || v["base"] !== connection.defaultBranch || !sha(v["head"]) || !sha(v["expectedBase"]) ||
      (v["expectedBranch"] !== null && !sha(v["expectedBranch"])) || !string(v["title"], 200) || !v["title"].trim() ||
      !string(v["body"], 20000) || !string(v["patch"], 200000) || (v["truncated"] !== undefined && v["truncated"] !== false) ||
      !Array.isArray(v["paths"]) || v["paths"].length > 10000 || !v["paths"].every(p => string(p, 4096) && p.length > 0) ||
      !string(v["createdAt"], 100) || !Number.isFinite(Date.parse(v["createdAt"])) ||
      !["prepared", "publishing", "uncertain", "published"].includes(String(v["state"]))) return invalid();
  const input = publicationInput({ branch: publicationBranch(v["branch"]), title: v["title"], body: v["body"] }, connection);
  const review: PublicationReview = { ...input, schema: "imbra.github-publication/1", id: v["id"], repository: connection.repository,
    base: String(v["base"]), head: v["head"], expectedBase: v["expectedBase"], expectedBranch: v["expectedBranch"], paths: v["paths"] as string[],
    patch: v["patch"], createdAt: v["createdAt"], state: v["state"] as PublicationReview["state"] };
  if (new Set(review.paths).size !== review.paths.length) return invalid();
  if (v["pullRequest"] !== undefined) {
    const pr = v["pullRequest"];
    if (!object(pr) || !Number.isSafeInteger(pr["number"]) || Number(pr["number"]) <= 0 ||
        pr["url"] !== `https://github.com/${connection.repository}/pull/${pr["number"]}` || pr["head"] !== review.head || pr["base"] !== review.base || typeof pr["draft"] !== "boolean") return invalid();
    review.pullRequest = { number: Number(pr["number"]), url: String(pr["url"]), head: review.head, base: review.base, draft: pr["draft"] };
  }
  if (review.state === "published" && !review.pullRequest) return invalid();
  return review;
}
export function readPublicationEnvelope(v: unknown, connection: GitHubConnection): PublicationReview {
  if (!object(v) || v["schema_version"] !== "imbra.code-projects/1") return invalid();
  return readPublication(v["review"], connection);
}
export function readPublications(v: unknown, connection: GitHubConnection): PublicationReview[] {
  if (!object(v) || v["schema_version"] !== "imbra.code-projects/1" || !Array.isArray(v["publications"]) || v["publications"].length > 100) return invalid();
  const records = v["publications"].map(r => readPublication(r, connection));
  if (new Set(records.map(r => r.id)).size !== records.length) return invalid();
  return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
export function samePublication(a: PublicationReview, b: PublicationReview): boolean {
  return ["id", "repository", "branch", "base", "head", "expectedBase", "expectedBranch", "title", "body", "patch", "createdAt"].every(k => a[k as keyof PublicationReview] === b[k as keyof PublicationReview]) && JSON.stringify(a.paths) === JSON.stringify(b.paths);
}
/** The host repeats these checks immediately before any remote mutation. */
export function publicationBlock(status: GitHubStatus | null, review?: PublicationReview, reconciling = false): string | null {
  // An uncertain attempt can recover an existing PR using reads after the local
  // head or remote base advances. The host still refuses any stale mutation.
  if (review && reconciling) return null;
  if (!status) return t("teamrun.publicationNeedsStatus");
  if (status.remoteChanged || status.remote.defaultBranch !== status.connection.defaultBranch) return t("teamrun.publicationBaseChanged");
  if (!status.remote.canPush || status.remote.archived) return t("teamrun.publicationNotWritable");
  if (status.comparison.truncated || !status.comparison.paths.length || !status.comparison.patch.trim()) return t("teamrun.publicationNoFullDiff");
  if (review) {
    if (!reconciling && review.state === "prepared" && Date.now() - Date.parse(review.createdAt) > 86400000) return t("teamrun.publicationExpired");
    if (review.repository !== status.connection.repository || review.base !== status.remote.defaultBranch || review.expectedBase !== status.remote.commit || review.head !== status.comparison.head || review.patch !== status.comparison.patch ||
        JSON.stringify(review.paths) !== JSON.stringify(status.comparison.paths)) return t("teamrun.publicationChanged");
  }
  return null;
}

export interface PublicationDraft {
  input: PublicationInput; records: PublicationReview[]; review: PublicationReview | null; status: GitHubStatus | null;
  pending: "prepare" | "publish" | "refresh" | null; ready: boolean; prepareUnknown: boolean; uncertain: Set<string>; message: string;
  listeners: Set<() => void>;
}
export function newPublicationDraft(): PublicationDraft {
  return { input: { branch: "", title: "", body: "" }, records: [], review: null, status: null, pending: null, ready: false,
    prepareUnknown: false, uncertain: new Set(), message: "", listeners: new Set() };
}
