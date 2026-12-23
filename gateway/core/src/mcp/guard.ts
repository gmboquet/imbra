export class McpGuard {
  private calls = 0;
  private consecutiveFailures = 0;

  constructor(
    private readonly server: string,
    private readonly maxCalls: number = Infinity,
    private readonly maxFailures: number = 3,
  ) {}

  check(): string | null {
    if (this.consecutiveFailures >= this.maxFailures) {
      return (
        `MCP server "${this.server}" circuit is open after ${this.consecutiveFailures} consecutive ` +
        `failures — failing open (the tool is treated as unavailable this session).`
      );
    }
    if (this.calls >= this.maxCalls) {
      return (
        `MCP server "${this.server}" call budget exhausted (${this.calls}/${this.maxCalls}) — ` +
        `refusing further remote calls this session.`
      );
    }
    return null;
  }

  recordCall(): void {
    this.calls += 1;
  }

  recordSuccess(): void {
    this.consecutiveFailures = 0;
  }

  recordFailure(): void {
    this.consecutiveFailures += 1;
  }

  get stats(): { calls: number; consecutiveFailures: number } {
    return { calls: this.calls, consecutiveFailures: this.consecutiveFailures };
  }
}
