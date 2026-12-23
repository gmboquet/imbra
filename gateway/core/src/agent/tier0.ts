export interface Tier0Options {

  baseUrl: string;

  name: string;

  apiKey?: string;

  fetchFn?: typeof fetch;

  timeoutMs?: number;
}

export interface Tier0Decision {
  tool: string | null;
  args: Record<string, unknown>;
  escalate: boolean;
}

export class Tier0Router {
  private readonly base: string;
  private readonly name: string;
  private readonly headers: Record<string, string>;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  readonly stats = { consulted: 0, answered: 0, escalated: 0, harvested: 0, failedOpen: 0 };

  constructor(opts: Tier0Options) {
    this.base = opts.baseUrl.replace(/\/$/, "");
    this.name = opts.name;
    this.headers = {
      "content-type": "application/json",
      ...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}),
    };
    this.fetchFn = opts.fetchFn ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 1500;
  }

  async call(input: string): Promise<Tier0Decision | null> {
    this.stats.consulted++;
    try {
      const res = await this.fetchFn(`${this.base}/v1/toolcallers/${this.name}/call`, {
        method: "POST",
        headers: this.headers,
        body: JSON.stringify({ input }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!res.ok) {
        this.stats.failedOpen++;
        return null;
      }
      const body = (await res.json()) as Tier0Decision;
      if (typeof body.escalate !== "boolean") {
        this.stats.failedOpen++;
        return null;
      }
      if (body.escalate) this.stats.escalated++;
      else this.stats.answered++;
      return { tool: body.tool ?? null, args: body.args ?? {}, escalate: body.escalate };
    } catch {
      this.stats.failedOpen++;
      return null;
    }
  }

  async feedback(input: string, call: { tool: string; args: Record<string, unknown> }): Promise<void> {
    try {
      const res = await this.fetchFn(`${this.base}/v1/toolcallers/${this.name}/feedback`, {
        method: "POST",
        headers: this.headers,
        body: JSON.stringify({ input, call }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (res.ok) this.stats.harvested++;
    } catch {

    }
  }
}
