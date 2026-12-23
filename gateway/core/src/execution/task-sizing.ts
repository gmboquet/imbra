export interface SizedTask { persona: string; task: string; produces: string[]; size?: "small" | "medium" | "large"; tokenBudget?: number }
export function taskAllowance(task: SizedTask): { minimum: number; maximum: number; weight: number } {
  const documentation = task.produces.length > 0 && task.produces.every(p => /\.(md|rst|txt)$/i.test(p));
  const size = task.size ?? "medium";
  const overhead = Math.ceil(task.task.length / 3);

  if (documentation) return { minimum: 18000 + overhead, maximum: 32000 + overhead, weight: 1 };
  if (task.persona === "reviewer") return { minimum: 12000 + overhead, maximum: 24000 + overhead, weight: 1 };
  const minimum = (size === "small" ? 16000 : size === "large" ? 20000 : 14000) + overhead;
  return { minimum, maximum: (size === "small" ? 48000 : size === "large" ? 110000 : 80000) + overhead, weight: size === "small" ? 1 : size === "large" ? 6 : 3 };
}

export function sizeTasks(tasks: SizedTask[], capacity: number): number[] {
  const scopes = tasks.map(taskAllowance), limits = tasks.map((t, i) => t.tokenBudget ?? scopes[i]!.minimum);
  if (limits.some((n, i) => n < scopes[i]!.minimum) || limits.reduce((a, b) => a + b, 0) > capacity)
    throw new Error(`Insufficient phase allowance: ${Math.ceil(limits.reduce((a, b) => a + b, 0))} tokens needed for useful work and handoffs; ${capacity} available. Submit fewer focused tasks or resume with a new question budget. No specialists started.`);
  let remaining = capacity - limits.reduce((a, b) => a + b, 0);
  while (remaining > 0) {
    const active = tasks.map((t, i) => !t.tokenBudget && limits[i]! < scopes[i]!.maximum ? i : -1).filter(i => i >= 0);
    if (!active.length) break;
    const weight = active.reduce((n, i) => n + scopes[i]!.weight, 0), available = remaining;
    for (const i of active) {
      const add = Math.min(remaining, scopes[i]!.maximum - limits[i]!, Math.max(1, Math.floor(available * scopes[i]!.weight / weight)));
      limits[i]! += add; remaining -= add;
    }
  }
  return limits;
}
