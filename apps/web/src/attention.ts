import { t } from "./i18n.js";

type Invoke = (command: string, args: unknown) => Promise<unknown>;

/** The desktop host's commands, when this page runs inside it; a browser has none. */
const hostInvoke = (): Invoke | undefined =>
  (globalThis as { __TAURI__?: { core?: { invoke?: Invoke } } }).__TAURI__?.core?.invoke;

const announced = new Set<string>();
let badged = 0;

/** Whether the person is looking at this window now. */
function looking(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "visible" &&
    (typeof document.hasFocus !== "function" || document.hasFocus());
}

/**
 * A run waiting on somebody, said where they will see it while they look elsewhere.
 *
 * A run that needs an approval stops until somebody answers, and the desktop host had a `notify`
 * command that only printed, which nothing called: somebody who switched to another application came
 * back minutes later to a run that had waited the whole time (2026-09-29). In the desktop app the Dock
 * icon now carries how many approvals are waiting, and bounces once for each new one while the window
 * is not in front. A browser tab has nothing to call and is left as it was.
 */
export function waitingOnYou(approvals: ReadonlyArray<{ approval_id: string; action: string }>, inFront: boolean = looking()): void {
  const invoke = hostInvoke();
  if (!invoke) return;
  if (approvals.length !== badged) {
    badged = approvals.length;
    void invoke("set_waiting", { count: badged }).catch(() => undefined);
  }
  const fresh = approvals.filter((approval) => !announced.has(approval.approval_id));
  for (const approval of fresh) announced.add(approval.approval_id);
  if (fresh.length === 0 || inFront) return;
  const first = fresh[0]!;
  void invoke("notify", { intent: {
    notification_id: first.approval_id, title: t("app.waitingOnYou"), body: first.action.slice(0, 200),
    route: "approval", subject_id: first.approval_id,
  } }).catch(() => undefined);
}
