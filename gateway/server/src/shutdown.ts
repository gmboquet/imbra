export function stopWithin(ms: number, stopping: readonly Promise<unknown>[], exit: () => void): void {
  let done = false;
  const once = (): void => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    exit();
  };
  const timer = setTimeout(once, ms);
  timer.unref?.();
  void Promise.allSettled(stopping).finally(once);
}
