/** A bounded wait for a producer read. Cancellation is passed down when the transport supports it. */
export class PanelReadEnded extends Error {
  constructor(readonly reason: "cancelled" | "deadline") {
    super(reason === "deadline" ? "The read did not answer before its deadline." : "The read was cancelled.");
  }
}

export function boundedPanelRead<T>(read: (signal: AbortSignal) => Promise<T>, deadlineMs: number): {
  promise: Promise<T>;
  cancel(): void;
} {
  const controller = new AbortController();
  let finish: (reason: "cancelled" | "deadline") => void = () => {};
  const promise = new Promise<T>((resolve, reject) => {
    let done = false;
    const complete = (run: () => void): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      run();
    };
    finish = (reason) => complete(() => { controller.abort(); reject(new PanelReadEnded(reason)); });
    const timer = setTimeout(() => finish("deadline"), deadlineMs);
    Promise.resolve().then(() => {
      if (controller.signal.aborted) throw new PanelReadEnded("cancelled");
      return read(controller.signal);
    }).then(
      (value) => complete(() => resolve(value)),
      (error: unknown) => complete(() => reject(error)),
    );
  });
  return { promise, cancel: () => finish("cancelled") };
}
