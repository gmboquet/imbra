export async function whileAnswering(
  answering: () => boolean,
  signal: AbortSignal,
  onWaiting: (waitedMs: number) => void,
  options: { everyMs?: number; sleep?: (ms: number, signal: AbortSignal) => Promise<void> } = {},
): Promise<number> {
  if (!answering() || signal.aborted) return 0;
  const every = options.everyMs ?? 2_000;
  const sleep = options.sleep ?? ((ms: number, stop: AbortSignal) => new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    stop.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
  }));
  let waited = 0;
  onWaiting(0);
  while (answering() && !signal.aborted) {
    await sleep(every, signal);
    waited += every;
    onWaiting(waited);
  }
  return waited;
}
