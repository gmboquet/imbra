import { createHash } from "node:crypto";

export const WARN_AT = 3;

export const STOP_AT = WARN_AT + 1;

export type RepeatVerdict =
  | { kind: "none" }

  | { kind: "warn"; times: number; notice: string }

  | { kind: "stop"; times: number; message: string };

export interface ObservedCall {

  id?: string;

  changesState?: boolean;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>).sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const digest = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 32);

const said = (output: string): string => digest(output.replace(/\s+/g, " ").trim());

const ORDINAL = ["", "first", "second", "third", "fourth", "fifth"];
const nth = (n: number): string => ORDINAL[n] ?? `${n}th`;

function stopMessage(tool: string, times: number, same: "error" | "result"): string {
  return `The model called ${tool} ${times} times with the same arguments and got the same ${same} each time, ` +
    "so the run was stopped rather than left to repeat it until its steps ran out.";
}

export function repeatStopped(message: string): "error" | "result" | null {
  const matched = /^The model called \S+ \d+ times with the same arguments and got the same (error|result) each time, so the run was stopped/.exec(message);
  return matched ? (matched[1] as "error" | "result") : null;
}

export function stoppedForRepeating(message: string): boolean {
  return repeatStopped(message) !== null;
}

export class RepeatedCalls {

  private readonly failures = new Map<string, { times: number; told: boolean }>();

  private readonly results = new Map<string, { result: string; times: number; told: boolean; changes: number; id?: string }>();

  private changes = 0;

  observe(tool: string, input: unknown, result: { output: string; isError?: boolean }, call: ObservedCall = {}): RepeatVerdict {
    const key = digest(`${tool}\u0000${canonical(input)}`);
    const before = this.changes;
    if (call.changesState === true) this.changes += 1;
    if (result.isError === true) {

      this.results.delete(key);
      return this.failed(tool, key, result.output);
    }

    for (const failure of [...this.failures.keys()]) if (failure.startsWith(`${key}:`)) this.failures.delete(failure);

    if (call.changesState === true) {
      this.results.delete(key);
      return { kind: "none" };
    }
    const outcome = said(result.output);
    const last = this.results.get(key);

    const seen = last !== undefined && last.result === outcome && last.changes === before
      ? last
      : { result: outcome, times: 0, told: false, changes: 0 };
    seen.times += 1;
    seen.changes = this.changes;
    if (call.id !== undefined) seen.id = call.id;
    this.results.set(key, seen);
    if (seen.told && seen.times >= STOP_AT) return { kind: "stop", times: seen.times, message: stopMessage(tool, seen.times, "result") };
    if (!seen.told && seen.times >= WARN_AT) {
      seen.told = true;
      return {
        kind: "warn",
        times: seen.times,
        notice: `[This is the ${nth(seen.times)} time this exact call -- ${tool} with these same arguments -- has returned ` +
          "this same result, with nothing changed in between: you already have this result, and called the same way " +
          "again it will return it again. Use what it says, change the arguments, use another tool, or answer with " +
          "what you have. If this same call returns the same result once more, the run will be stopped.]",
      };
    }
    return { kind: "none" };
  }

  forgetUnseen(visible: (id: string) => boolean): void {
    for (const [key, last] of [...this.results]) if (last.id !== undefined && !visible(last.id)) this.results.delete(key);
  }

  private failed(tool: string, call: string, output: string): RepeatVerdict {
    const key = `${call}:${said(output)}`;
    const seen = this.failures.get(key) ?? { times: 0, told: false };
    seen.times += 1;
    this.failures.set(key, seen);
    if (seen.told && seen.times >= STOP_AT) return { kind: "stop", times: seen.times, message: stopMessage(tool, seen.times, "error") };
    if (!seen.told && seen.times >= WARN_AT) {
      seen.told = true;
      return {
        kind: "warn",
        times: seen.times,
        notice: `[This is the ${nth(seen.times)} time this exact call -- ${tool} with these same arguments -- has failed, ` +
          "each time with the error above. Called the same way again, it will fail the same way. Change the arguments " +
          "to what the error asks for, use another tool, or answer with what you have and say what you could not do. " +
          "If this same call fails once more, the run will be stopped.]",
      };
    }
    return { kind: "none" };
  }
}
