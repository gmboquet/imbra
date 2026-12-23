export type PauseState = "running" | "pausing" | "paused";

export class PauseGate {
  private requested = false;
  private parked = 0;
  private working = 0;
  private waiters: Array<() => void> = [];
  private heldSince: number | null = null;
  private held = 0;
  private readonly watchers = new Set<(state: PauseState) => void>();

  constructor(private readonly now: () => number = Date.now) {}

  watch(listener: (state: PauseState) => void): () => void {
    this.watchers.add(listener);
    return () => { this.watchers.delete(listener); };
  }

  private changed(): void {
    const state = this.state;
    if (state === "paused" && this.heldSince === null) this.heldSince = this.now();
    if (state !== "paused" && this.heldSince !== null) {
      this.held += this.now() - this.heldSince;
      this.heldSince = null;
    }
    for (const listener of [...this.watchers]) {
      try { listener(state); } catch {   }
    }
  }

  get state(): PauseState {
    return !this.requested ? "running" : this.parked > 0 && this.working === 0 ? "paused" : "pausing";
  }

  beginWork(): () => void {
    this.working++;
    this.changed();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.working--;
      this.changed();
    };
  }

  get heldMs(): number {
    return this.held + (this.heldSince === null ? 0 : this.now() - this.heldSince);
  }

  pause(): boolean {
    if (this.requested) return false;
    this.requested = true;
    this.changed();
    return true;
  }

  resume(): boolean {
    if (!this.requested) return false;
    this.requested = false;
    const waiting = this.waiters;
    this.waiters = [];
    for (const wake of waiting) wake();
    this.changed();
    return true;
  }

  async checkpoint(signal?: AbortSignal, onParked?: () => void, onReleased?: (heldMs: number) => void): Promise<void> {
    if (!this.requested || signal?.aborted) return;
    const started = this.now();
    this.parked += 1;
    onParked?.();
    this.changed();
    try {
      await new Promise<void>((resolve) => {
        const onAbort = (): void => {
          this.waiters = this.waiters.filter((wake) => wake !== release);
          resolve();
        };
        const release = (): void => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        this.waiters.push(release);
        signal?.addEventListener("abort", onAbort, { once: true });
        if (signal?.aborted) onAbort();
        else if (!this.requested) release();
      });
    } finally {
      this.parked -= 1;
      onReleased?.(this.now() - started);
      this.changed();
    }
  }
}

export interface SteerMessage {
  id: string;
  text: string;
}

export class SteerInbox {
  private queue: SteerMessage[] = [];
  private closed = false;

  onChange?: () => void;

  get pending(): number {
    return this.queue.length;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  offer(message: SteerMessage): boolean {
    if (this.closed) return false;
    this.queue.push({ id: message.id, text: message.text });
    this.onChange?.();
    return true;
  }

  take(): SteerMessage[] {
    if (this.queue.length === 0) return [];
    const taken = this.queue;
    this.queue = [];
    this.onChange?.();
    return taken;
  }

  close(): SteerMessage[] {
    if (this.closed) return [];
    this.closed = true;
    const left = this.queue;
    this.queue = [];
    this.onChange?.();
    return left;
  }
}

export class PausableTimer {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private startedAt = 0;
  private remaining: number;
  private finished = false;

  constructor(ms: number, private readonly fire: () => void, private readonly now: () => number = Date.now) {
    this.remaining = ms;
    this.start();
  }

  private start(): void {
    this.startedAt = this.now();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.finished = true;
      this.fire();
    }, Math.max(0, this.remaining));
  }

  hold(): void {
    if (this.timer === null || this.finished) return;
    clearTimeout(this.timer);
    this.timer = null;
    this.remaining -= this.now() - this.startedAt;
  }

  release(): void {
    if (this.timer !== null || this.finished) return;
    this.start();
  }

  follow(state: PauseState): void {
    if (state === "paused") this.hold();
    else this.release();
  }

  clear(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.finished = true;
  }
}

export interface RunControl {

  keepInboxOpen?: boolean;
  gate?: PauseGate;
  inbox?: SteerInbox;
}
