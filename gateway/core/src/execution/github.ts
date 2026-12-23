import { hostProcess } from "./host-process.js";
import { homedir } from "node:os";
import { join } from "node:path";

export interface GitHubRepository { repository: string; url: string; private: boolean; defaultBranch: string; commit: string; canPush: boolean; archived: boolean; sizeKiB: number }
export interface GitHubPullRequest { number: number; url: string; head: string; base: string; draft: boolean }
export function githubBranch(raw: unknown): string {
  if (typeof raw !== "string" || raw.length > 200 || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(raw) || raw.includes("..") || raw.split("/").some(p => !p || p.startsWith(".") || p.endsWith(".") || p.endsWith(".lock"))) throw new Error("Provide a valid feature branch name.");
  return raw;
}
export function githubRepository(raw: unknown): string {
  if (typeof raw !== "string") throw new Error("Provide a GitHub owner/repository or https://github.com/owner/repository URL.");
  const repo = raw.trim().replace(/^https:\/\/github\.com\//, "").replace(/\/$/, "").replace(/\.git$/, "");
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9_.-]{1,100}$/.test(repo) || [".", ".."].includes(repo.split("/")[1]!)) throw new Error("Only a GitHub owner/repository is supported; credentials, query strings and arbitrary hosts are not accepted.");
  return repo;
}

export function githubEnvironment(): NodeJS.ProcessEnv {
  return { PATH: "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin", HOME: homedir(), GH_CONFIG_DIR: process.env.GH_CONFIG_DIR ?? join(homedir(), ".config", "gh"), GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_PAGER: "cat", GH_HOST: "github.com",
    ...Object.fromEntries(["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy"].filter(k => process.env[k]).map(k => [k, process.env[k]])),
    ...(process.env.GH_TOKEN ? { GH_TOKEN: process.env.GH_TOKEN } : {}), ...(process.env.GITHUB_TOKEN ? { GITHUB_TOKEN: process.env.GITHUB_TOKEN } : {}) };
}

export class GitHubClient {

  protected async api(path: string, body?: Record<string, unknown>): Promise<any> {
    let output: string;
    try { output = (await hostProcess("gh", ["api", "--hostname", "github.com", "--method", body ? "POST" : "GET", path, ...(body ? ["--input", "-"] : [])], { env: githubEnvironment(), ...(body ? { input: JSON.stringify(body) } : {}), timeout: 20000, maxBytes: 2 * 1024 * 1024 })).toString(); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("GitHub CLI is unavailable. Install gh and sign in on this computer.");
      throw new Error("GitHub access failed or timed out. Check this computer's gh login and repository access.");
    }
    return JSON.parse(output);
  }
  async inspect(raw: string): Promise<GitHubRepository> {
    const requested = githubRepository(raw), data = await this.api(`repos/${requested}`);
    const repository = githubRepository(data.full_name);
    if (typeof data.default_branch !== "string" || !data.default_branch || !Number.isSafeInteger(data.size) || data.size < 0) throw new Error("GitHub repository has no supported default branch.");
    const head = await this.api(`repos/${repository}/commits/${encodeURIComponent(data.default_branch)}`);
    if (typeof head.sha !== "string" || !/^[a-f0-9]{40}$/.test(head.sha)) throw new Error("GitHub returned an invalid commit.");
    return { repository, url: `https://github.com/${repository}`, private: data.private === true, defaultBranch: data.default_branch, commit: head.sha, canPush: data.permissions?.push === true, archived: data.archived === true, sizeKiB: data.size };
  }
  async branch(raw: string, branch: string): Promise<string | null> {
    const repository = githubRepository(raw); githubBranch(branch);
    const rows = await this.api(`repos/${repository}/git/matching-refs/heads/${encodeURIComponent(branch)}`);
    if (!Array.isArray(rows)) throw new Error("GitHub returned invalid branch information.");
    const match = rows.find(r => r.ref === `refs/heads/${branch}`);
    if (!match) return null;
    if (!/^[a-f0-9]{40}$/.test(match.object?.sha ?? "")) throw new Error("GitHub returned an invalid branch commit.");
    return match.object.sha;
  }
  private pullRequestReceipt(repository: string, base: string, head: string, result: any): GitHubPullRequest {
    if (!Number.isSafeInteger(result.number) || result.number <= 0 || result.head?.sha !== head || result.base?.ref !== base || result.html_url !== `https://github.com/${repository}/pull/${result.number}`) throw new Error("Pull-request outcome needs reconciliation; inspect GitHub status before retrying.");
    return { number: result.number, url: result.html_url, head, base, draft: result.draft === true };
  }
  async existingPullRequest(raw: string, branch: string, base: string, head: string): Promise<GitHubPullRequest | null> {
    const repository = githubRepository(raw); githubBranch(branch); githubBranch(base);
    const rows = await this.api(`repos/${repository}/pulls?state=open&head=${encodeURIComponent(repository.split("/")[0] + ":" + branch)}&base=${encodeURIComponent(base)}`);
    if (!Array.isArray(rows)) throw new Error("GitHub returned invalid pull-request information.");
    const existing = rows.find(r => r.head?.ref === branch && r.head?.repo?.full_name?.toLowerCase() === repository.toLowerCase() && r.base?.ref === base);
    return existing ? this.pullRequestReceipt(repository, base, head, existing) : null;
  }
  async draftPullRequest(raw: string, branch: string, base: string, head: string, title: string, body: string): Promise<GitHubPullRequest> {
    const repository = githubRepository(raw);
    const existing = await this.existingPullRequest(repository, branch, base, head);
    return existing ?? this.pullRequestReceipt(repository, base, head, await this.api(`repos/${repository}/pulls`, { title, body, head: branch, base, draft: true }));
  }
}
