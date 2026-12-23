import { count } from "./presentation.js";
import {
  confirmationRequired,
  credentialAdvice,
  metricLine,
  promotionOutcome,
  protocolVerdict,
  type CredentialStatus,
  type DeviceRow,
  type TrainingJobRow,
} from "./admin-model.js";
import { t } from "./i18n.js";
import { retireControl } from "./retire-control.js";

/**
 * The administrative surfaces, rendered.
 *
 * Every one of these describes something the platform owns. The client shows what is true and offers
 * the command; it does not compute the answer, and it never holds the thing it is describing — most
 * visibly with credentials, where the value never reaches this module at all.
 */

export class AdminViewError extends Error {}

/**
 * What a list says when it holds nothing.
 *
 * A heading with nothing under it reads as broken — the reader cannot tell "there are none" from "this
 * failed to load", and the second is the one they will assume. An empty list is an honest answer, but it
 * has to actually be said.
 */
function emptyState(text: string): HTMLElement {
  const note = document.createElement("p");
  note.className = "muted";
  note.dataset.empty = "true";
  note.textContent = text;
  return note;
}

function labelled(text: string, className = "muted"): HTMLElement {
  const el = document.createElement("span");
  el.className = className;
  el.textContent = text;
  return el;
}

/**
 * Credentials.
 *
 * Takes statuses that already have no secret in them, so there is no path from here to a rendered key
 * even by mistake. Unconfigured providers sort first: the list exists to show what needs attention,
 * and burying that under working entries would defeat it.
 */
export interface ModelSubstitution {
  provider: string;
  asked: string;
  served: string;
  lastSeen: string;
  seen: number;
}

/**
 * "You asked for X, and Y answered" — said on the provider it happened to.
 *
 * Beside the key rather than in a panel of its own, because it answers the same question the key row
 * answers: what is actually on the other end of this. A provider that has never substituted says
 * nothing, so the line only ever appears when it is worth reading.
 */
function substitutionNote(rows: readonly ModelSubstitution[]): HTMLElement {
  const note = document.createElement("p");
  note.className = "substitution-note";
  note.dataset.substitutions = String(rows.length);
  const pairs = rows.map((r) => `${r.asked} is answered by ${r.served}`).join("; ");
  // The consequence, not just the observation. Somebody reading "answered by remote-v4-flash" and
  // nothing else has to work out for themselves that their cost figure now names the wrong model.
  note.textContent =
    t("settings.aResultAPriceOr", { pairs }) +
    t("settings.toTheModelThatActually");
  return note;
}

export function renderCredentials(
  container: HTMLElement,
  statuses: readonly CredentialStatus[],
  substitutions: readonly ModelSubstitution[] = [],
): void {
  const list = document.createElement("ul");
  list.className = "admin-credentials";
  list.setAttribute("aria-label", t("settings.providerCredentials"));

  const ordered = [...statuses].sort((a, b) => Number(a.configured) - Number(b.configured));
  for (const status of ordered) {
    const row = document.createElement("li");
    row.dataset.provider = status.provider;
    row.dataset.configured = String(status.configured);

    const name = document.createElement("strong");
    name.textContent = status.provider;
    row.append(name);
    // Where it runs matters as much as whether it works: a local provider costs nothing and leaves no
    // data anywhere, and that is worth seeing at a glance.
    row.append(labelled(status.local ? t("settings.local") : t("settings.remote")));
    // "not set" is only true when something was meant to set it. A provider that needs no key is
    // configured and working, and calling it unset sends someone looking for a variable to export.
    row.append(labelled(status.maskedPrefix ?? (status.configured ? t("settings.noKeyNeeded") : t("settings.notSet"))));
    row.append(labelled(credentialAdvice(status)));
    const substituted = substitutions.filter((sub) => sub.provider === status.provider);
    if (substituted.length > 0) row.append(substitutionNote(substituted));
    list.append(row);
  }
  container.replaceChildren(
    ordered.length === 0
      ? emptyState(t("settings.noProvidersAreConfiguredOn"))
      : list,
  );
}

/**
 * Gateway and devices.
 *
 * A protocol mismatch replaces the device list rather than sitting above it. Showing devices you cannot
 * actually talk to invites someone to act on them.
 */
export function renderDevices(
  container: HTMLElement,
  devices: readonly DeviceRow[],
  protocol: { clientSupports: readonly string[]; daemonRequires: string },
): void {
  const verdict = protocolVerdict(protocol.clientSupports, protocol.daemonRequires);
  if (!verdict.ok) {
    const problem = document.createElement("p");
    problem.className = "error";
    problem.setAttribute("role", "alert");
    problem.textContent = verdict.message;
    container.replaceChildren(problem);
    return;
  }

  const list = document.createElement("ul");
  list.className = "admin-devices";
  list.setAttribute("aria-label", t("settings.pairedDevices"));
  for (const device of devices) {
    const row = document.createElement("li");
    row.dataset.deviceId = device.deviceId;
    row.dataset.revoked = String(device.revoked);
    const name = document.createElement("strong");
    name.textContent = device.label;
    row.append(name);
    // What it may cause, not merely that it is paired: "paired" says nothing about what a device can do,
    // and a phone that can only read and approve is a different thing from one that can write.
    row.append(labelled(device.effects.join(", ") || t("settings.noEffects")));
    row.append(labelled(device.lastSeenAt ? t("settings.lastSeen", { lastSeenAt: device.lastSeenAt }) : t("settings.neverSeen")));
    if (!device.revoked) {
      const revoke = document.createElement("button");
      revoke.type = "button";
      revoke.dataset.revoke = device.deviceId;
      // Named for the device it cuts off. Two paired phones produced two buttons both announcing
      // "Revoke", so the one person who most needs to know which device they are about to disconnect
      // was told nothing -- the same defect the Retire and Withdraw buttons were each fixed for, on a
      // control whose effect is harder to undo than either.
      revoke.setAttribute("aria-label", t("settings.revoke2", { label: device.label }));
      revoke.textContent = t("settings.revoke");
      row.append(revoke);
    } else {
      // Kept visible rather than filtered out, so "what was this and when did we stop trusting it"
      // stays answerable — which is the question you have exactly when something has gone wrong.
      row.append(labelled(t("settings.revoked")));
    }
    list.append(row);
  }
  container.replaceChildren(
    devices.length === 0 ? emptyState(t("settings.noDevicesArePairedWith")) : list,
  );
}

/**
 * Stored knowledge in Settings: how much there is, and where it is kept in order.
 *
 * This listed every fact a second time — the same rows as Info › Facts, each titled with the
 * statement as stored, behind a collapsed "Advanced runtime settings" — and it was the only place a
 * fact could be retired. Both lists said "Showing 25 of 90 stored". Retiring, the warning when other
 * facts rest on one, and which recogniser read it are on the Facts rows now, so this says how many
 * there are and opens the list.
 *
 * `held` is the store's count, not the window the daemon sent: the daemon sends the newest five
 * hundred and publishes the real total beside them.
 */
export function renderStoredSummary(container: HTMLElement, held: number): void {
  if (held <= 0) {
    container.replaceChildren(emptyState(t("settings.nothingHasBeenStoredYet")));
    return;
  }
  const line = document.createElement("p");
  line.className = "stored-summary";
  line.dataset.storedCount = String(held);
  const said = labelled(t("settings.factsStored", { count: held }), "");
  const open = document.createElement("button");
  open.type = "button";
  open.className = "secondary";
  open.dataset.openFacts = "true";
  open.textContent = t("settings.openFacts");
  line.append(said, open);
  container.replaceChildren(line);
}

/** Training jobs, with cost confirmation and the promotion verdict shown rather than implied. */
export function renderTraining(
  container: HTMLElement,
  corpus: {
    total: number;
    verified: number;
    unverified: number;
    unlabelled: number;
    diagnosis?: string;
    /**
     * The tool calls a fit would actually run on.
     *
     * A different corpus from the traces above, answering a different question, and the one the button
     * below this uses. With 14,353 imported calls on disk the panel read "0 examples … unusable for
     * training" directly above a button that would have trained on every one of them — a true
     * sentence about the corpus nobody was asking about.
     */
    calls?: { total: number; succeeded: number; failed: number; tasks: number };
  },
  jobs: readonly TrainingJobRow[],
  /*
   * Everything else, named.
   *
   * Three of these arrived within one change and two of them were arrays, which is the arrangement
   * that lets a caller pass the serving list where the nominations go and typecheck cleanly. It also
   * lets the optional ones stay optional without ordering games.
   */
  options: {
    /** What is answering for each specialist right now, which is state rather than history. */
    serving?: ReadonlyArray<{
      /** Whether anything actually answers requests with this build. Absent reads as unknown. */
      answering?: boolean;
      specialist: string;
      adapter: string | null;
      metric: number;
      metricName: string;
      heldOut: number;
    }>;
    /**
     * Whether a fit can be attempted at all, and why not when it cannot.
     *
     * Offering a button that always fails is worse than saying plainly that no trainer is nominated on
     * this machine: the first teaches somebody the feature is broken, the second tells them what to do.
     */
    startable?: { ok: boolean; because: string };
    nominations?: readonly { persona: string; modelClass: string; because: string }[];
    /**
     * How the thing making those nominations has done at making them.
     *
     * Shown beside the proposals rather than in a panel of its own, because it is the only thing that
     * makes a proposal worth reading: "this cohort is worth fitting" from a proposer whose last eight
     * suggestions were all refused by the gate is a different sentence from the same words out of one
     * with a record. Null on a workspace that has never nominated anything.
     */
    configurator?: {
      acted: number;
      promoted: number;
      pending: number;
      accuracy: number | null;
      needed: number;
      verdict: string;
    } | null;
    /**
     * Whether a trained auditor could beat this workspace's own record, and what it would have to beat.
     *
     * The daemon computes this on every read and its own doc says it is "published so 'is the auditor
     * ready to train' stops being a question somebody has to reason about" — and nothing showed it.
     * Found by cross-checking which extension keys the client reads against which the daemon
     * publishes: this was the one published and read by nobody.
     *
     * Beside the corpus rather than in a panel of its own, because it is a fact about that corpus:
     * only checked pieces can score an auditor, so the number here moves for the same reason the
     * counts above it do.
     */
    auditor?: { cases: number; agreement: number | null; failureRecall: number | null; ready: boolean; verdict: string } | null;
  } = {},
): void {
  const {
    serving = [],
    nominations = [],
    configurator = null,
    startable = { ok: false, because: "No training jobs have been started." },
  } = options;
  const summary = document.createElement("p");
  summary.className = "admin-corpus";
  // The verified count is the one that matters: unlabelled examples cannot train anything, and a
  // headline total would overstate what the corpus is worth.
  /*
   * Three states, because two of them were being collapsed into silence.
   *
   * The line read "0 verified of 19" beside a diagnosis reading "8 labelled of 19", which is the same
   * corpus described two ways: eight examples carry an outcome nobody has confirmed, and they were
   * simply not mentioned. "0 verified" alone reads as "nothing has happened here", when in fact eight
   * runs have produced something and are waiting on a check.
   */
  const outcomes = [
    t("settings.verified", { verified: corpus.verified }),
    ...(corpus.unverified > 0 ? [`${corpus.unverified} recorded but unconfirmed`] : []),
    t("settings.unlabelledAndUnusableForTraining", { unlabelled: corpus.unlabelled }),
  ];
  summary.textContent = `${count(corpus.total, t("settings.example"))}: ${outcomes.join(", ")}`;

  /* Training uses the tool-call corpus. The summary above counts delegation traces separately. */
  const trainable = document.createElement("p");
  trainable.className = "admin-corpus";
  trainable.dataset.corpus = "calls";
  if (corpus.calls && corpus.calls.total > 0) {
    const c = corpus.calls;
    trainable.textContent =
      t("settings.toFitAToolCaller", { count: count(c.total, t("settings.recordedToolCall")), succeeded: c.succeeded }) +
      t("settings.thatDidNotAcross", { failed: c.failed, count: count(c.tasks, "distinct task") });
  } else {
    // Distinguished from "plenty recorded and none of it usable", which is a different problem with a
    // different answer.
    trainable.textContent =
      t("settings.noToolCallsHaveBeen") +
      t("settings.fromOrdinaryUseAndFrom");
  }

  // The counts say what is there; the diagnosis says why it is not enough, which is the part somebody
  // can act on. Without it "0 of 0" reads as a defect rather than as "nothing has been delegated".
  const why = document.createElement("p");
  why.className = "muted";
  why.dataset.diagnosis = "corpus";
  if (corpus.diagnosis) why.textContent = corpus.diagnosis;

  /*
   * What an auditor would have to beat, and whether there is enough here to say.
   *
   * Recall travels beside agreement rather than folded into it, the same way the daemon publishes it:
   * an auditor agreeing on every success and missing every failure scores 95% and is actively harmful.
   */
  const auditorLine = document.createElement("p");
  auditorLine.className = "muted";
  auditorLine.dataset["auditor"] = options.auditor?.ready ? "ready" : "not-ready";
  if (options.auditor) {
    const numbers =
      options.auditor.agreement === null
        ? ""
        : t("settings.agreeingWithTheRuntimeOn", { round: Math.round(options.auditor.agreement * 100) }) +
          t("settings.catchingTheFailuresWhichIs", { value: options.auditor.failureRecall === null ? t("settings.anUnmeasuredShareOf") : t("settings.of", { round: Math.round(options.auditor.failureRecall * 100) }) });
    auditorLine.textContent = `${options.auditor.verdict}${numbers}`;
  }

  const list = document.createElement("ul");
  list.className = "admin-jobs";
  list.setAttribute("aria-label", t("settings.trainingJobs"));
  for (const job of jobs) {
    const row = document.createElement("li");
    row.dataset.jobId = job.jobId;
    row.dataset.status = job.status;
    const name = document.createElement("strong");
    name.textContent = job.recipeId;
    row.append(name, labelled(`${job.status} · ${job.target}`));

    const confirm = confirmationRequired(job);
    if (confirm) {
      const notice = document.createElement("p");
      notice.className = "error";
      notice.dataset.confirmation = job.jobId;
      notice.textContent = confirm;
      row.append(notice);
    }

    /*
     * What the run produced, and what the gate did with it.
     *
     * There used to be a Promote button here, enabled or disabled by a promotion rule the client ran
     * itself. Two things were wrong with that. The rule was a second implementation of the runtime's
     * gate and would disagree with it eventually; and it was gated on `status === "finished"`, a value
     * no daemon has ever published, so against a real daemon the whole block was dead and every
     * completed job rendered as a bare status line.
     *
     * The runtime decides and records what it decided. This shows it.
     */
    const score = metricLine(job);
    if (score) row.append(labelled(score));

    const outcome = promotionOutcome(job);
    const said =
      outcome.state === "promoted"
        ? t("settings.promoted", { because: outcome.because })
        : outcome.state === "rejected"
          ? t("settings.notPromoted", { because: outcome.because })
          : outcome.because;
    /*
     * A trainer's own words keep their lines.
     *
     * A failed job's reason is what the trainer printed, and for a crash that is a Python traceback:
     * the file, the line, the frame, then the exception. In a `<p>` every one of those newlines
     * collapses to a space and the whole structure runs together into one paragraph of prose that is
     * not prose -- the exception ends up mid-sentence between two file paths.
     *
     * A verdict that is one sentence stays a paragraph, which is what it is.
     */
    const verdict = document.createElement(said.includes("\n") ? "pre" : "p");
    verdict.className = outcome.state === "rejected" ? "muted" : "admin-verdict";
    verdict.dataset.outcome = outcome.state;
    verdict.textContent = said;
    row.append(verdict);
    list.append(row);
  }
  // What the corpus would support, shown before the jobs, because it is the thing a reader can act on
  // when there are no jobs — and there will be no jobs until somebody acts on one.
  const nominated = document.createElement("ul");
  nominated.className = "admin-jobs";
  nominated.setAttribute("aria-label", t("settings.trainingTheCorpusWouldSupport"));
  for (const n of nominations) {
    const row = document.createElement("li");
    row.dataset.nomination = `${n.persona}:${n.modelClass}`;
    const name = document.createElement("strong");
    name.textContent = `${n.persona} · ${n.modelClass}`;
    row.append(name, labelled(n.because));
    nominated.append(row);
  }
  /*
   * The proposer's record, in its own words.
   *
   * A rate is shown only once enough proposals have reached the gate for one to mean anything; below
   * that the daemon sends null and the verdict says how far off it is. A hit rate over three
   * proposals is a number somebody will quote.
   */
  const proposerRecord = document.createElement("p");
  proposerRecord.className = "muted";
  proposerRecord.dataset.configurator = configurator ? String(configurator.acted) : "none";
  proposerRecord.textContent = configurator?.verdict ?? "";

  /*
   * Which adapter won each specialist's gate — and, said plainly, whether anything answers with it.
   *
   * The job list is history; this is state, and they are different questions. What this must not do is
   * imply the second question has an answer it does not: the daemon fits, gates, promotes and records
   * a winner, and no code path loads the adapter to serve a request. The trainer produces MLX LoRA
   * adapters and the runtime reaches local models through ollama, which does not load them.
   *
   * So the row says which build won and that it is not yet answering. A panel headed "what is
   * answering right now" over a build that answers nothing would be the most consequential untrue
   * thing in this application — somebody would conclude their agent had changed behaviour, and act on
   * a difference that is not there.
   */
  const servingList = document.createElement("ul");
  servingList.className = "admin-jobs";
  servingList.setAttribute("aria-label", t("settings.whichBuildWonEachGate"));
  for (const row of serving) {
    const item = document.createElement("li");
    item.dataset.serving = row.specialist;
    const name = document.createElement("strong");
    name.textContent = row.specialist;
    item.append(
      name,
      labelled(
        row.adapter
          ? t("settings.onHeldOut", { metricName: row.metricName, metric: row.metric, heldOut: row.heldOut })
          : t("settings.theBaseModelUnmodified"),
      ),
    );
    if (row.adapter && row.answering === false) {
      // Beside the score rather than in a footnote: a reader looking at "0.71 on 300 held out" is
      // deciding whether their agent behaves differently now, and the answer is no.
      item.append(
        labelled(
          t("settings.notAnsweringRequestsYetThis") +
            t("settings.theAdapterToServeThe"),
        ),
      );
    }
    if (row.adapter) {
      const back = document.createElement("button");
      back.type = "button";
      back.dataset.rollback = row.specialist;
      // One action, named for what it undoes. This is reached for when a specialist is misbehaving,
      // which is not the moment to work out which recipe to rebuild.
      back.setAttribute("aria-label", t("settings.rollBackToWhatIt", { specialist: row.specialist }));
      back.textContent = t("settings.rollBack");
      item.append(back);
    }
    servingList.append(item);
  }

  container.replaceChildren(
    summary,
    ...(corpus.diagnosis ? [why] : []),
    ...(options.auditor ? [auditorLine] : []),
    // Directly under the trace counts, because the two are easily mistaken for each other and the
    // second is the one the button below acts on.
    trainable,
    ...(serving.length > 0 ? [heading(t("settings.servingNow")), servingList] : []),
    ...(nominations.length > 0 ? [nominated] : []),
    ...(nominations.length > 0 && configurator ? [proposerRecord] : []),
    heading(t("settings.runs")),
    jobs.length === 0 ? emptyState(startable.because) : list,
    ...(startable.ok ? [tuningControls(), startButtons()] : []),
    rebuildButton(),
    heading(t("settings.sharingWhatThisWorkspaceHas")),
    shareControls(),
  );
}

function heading(text: string): HTMLElement {
  const el = document.createElement("h4");
  el.textContent = text;
  return el;
}

/**
 * Re-derive the corpus from the event log.
 *
 * The corpus is a projection, and for the life of the project the projection dropped every call any
 * delegate made. The events were never lost — that is what a durable log is for — so the corpus can
 * be re-derived, and doing it once here recovered 129 calls to 252 and took a fitted specialist from
 * 0.42 to 0.57.
 *
 * Always offered, not only when something is missing: whether anything is missing is exactly what
 * this answers, and it adds only what the corpus does not already hold, so pressing it on a healthy
 * workspace does nothing and says so.
 */
function rebuildButton(): HTMLElement {
  const wrap = document.createElement("p");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary";
  button.dataset.rebuildCorpus = "true";
  button.setAttribute("aria-label", t("settings.rebuildTheToolCallCorpus"));
  button.textContent = t("settings.rebuildTheCorpusFromThe");
  const note = document.createElement("span");
  note.className = "muted";
  note.textContent = t("settings.addsOnlyCallsTheCorpus");
  wrap.append(button, note);
  return wrap;
}

/**
 * Writing a bundle out, and taking one in.
 *
 * Export writes a file on this machine and sends nothing anywhere; what happens to that file is a
 * decision for the person who asked for it, which is the only place that decision belongs. The
 * wording says so, because "export" in most software means "upload" and being wrong about that here
 * would be being wrong about somebody's transcript of their working day.
 *
 * Import takes a path rather than a URL for the same reason in reverse: fetching a bundle from
 * somewhere would make this a network client, and a corpus is untrusted input whether it arrives over
 * HTTP or on a memory stick. Either way every example is re-checked here before anything keeps it.
 */
function shareControls(): HTMLElement {
  const wrap = document.createElement("div");

  const outNote = document.createElement("p");
  outNote.className = "muted";
  outNote.textContent =
    t("settings.writesAFileOnThis") +
    t("settings.attachedSoWhoeverReceivesIt") +
    t("settings.theRedactorCannotJudgeIs");
  const out = document.createElement("button");
  out.type = "button";
  out.className = "secondary";
  out.dataset.exportCorpus = "true";
  out.setAttribute("aria-label", t("settings.writeAShareableBundleOf"));
  out.textContent = t("settings.writeAShareableBundle");

  const inNote = document.createElement("p");
  inNote.className = "muted";
  inNote.textContent =
    t("settings.aBundleFromSomewhereElse") +
    t("settings.andImportingPromotesNothingImported") +
    t("settings.workspaceSOwnGate");
  const field = document.createElement("input");
  field.type = "text";
  field.id = "bundle-path";
  field.placeholder = "/path/to/a/bundle.json" /* i18n-exempt: an identifier, the same in every language */;
  field.spellcheck = false;
  const label = document.createElement("label");
  label.setAttribute("for", "bundle-path");
  label.textContent = t("settings.bundleFileOnThisMachine");
  const take = document.createElement("button");
  take.type = "button";
  take.className = "secondary";
  take.dataset.importCorpus = "true";
  take.setAttribute("aria-label", t("settings.reCheckAndImportA"));
  take.textContent = t("settings.checkAndImport");

  wrap.append(outNote, out, inNote, label, field, take);
  return wrap;
}

/**
 * The specialists a workspace can fit, offered as one button each rather than one button and a picker.
 *
 * They learn different things and are gated on different questions, so they are two decisions and not
 * one decision with a setting. The formatter learns to emit a call and nothing else. The reasoner
 * learns to say why in a sentence or two and then emit it, distilled from the reasoning a stronger
 * model recorded when it made the same call — which only exists for calls imported from a harness
 * whose model thought out loud, and the second line says so rather than letting somebody press a
 * button that will refuse.
 */
function startButtons(): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "specialist-choices";

  const formatter = document.createElement("button");
  formatter.type = "button";
  formatter.dataset.trainStart = "tool-call-formatter";
  formatter.setAttribute("aria-label", t("settings.fitTheToolCallFormatter2"));
  formatter.textContent = t("settings.fitTheToolCallFormatter");

  const formatterNote = document.createElement("span");
  formatterNote.className = "muted";
  formatterNote.textContent = t("settings.learnsToEmitOneTool");

  const reasoner = document.createElement("button");
  reasoner.type = "button";
  reasoner.className = "secondary";
  reasoner.dataset.trainStart = "tool-call-reasoner";
  reasoner.setAttribute("aria-label", t("settings.fitTheToolCallReasoner2"));
  reasoner.textContent = t("settings.fitTheToolCallReasoner");

  const reasonerNote = document.createElement("span");
  reasonerNote.className = "muted";
  reasonerNote.textContent =
    t("settings.learnsToSayWhyIn") +
    t("settings.strongerModelRecordedWhenIt") +
    t("settings.modelThinksOutLoud");

  /*
   * And the reader, which is fitted on something else entirely.
   *
   * The other two learn from tool calls this workspace recorded. This one learns from pages somebody
   * read and answered by hand in Knowledge — a different corpus, a different metric, and the one
   * specialist whose training data a person makes deliberately rather than by working.
   *
   * Offered even where the corpus is thin, because the daemon's refusal is the useful answer: it says
   * how many pages are answered, how many a fit needs, and that the same answers are improving the
   * repair layer meanwhile. A button hidden until it would succeed teaches nothing about how to get
   * there.
   */
  const reader = document.createElement("button");
  reader.type = "button";
  reader.className = "secondary";
  reader.dataset.trainStart = "page-reader";
  reader.setAttribute("aria-label", t("settings.fitAPageReaderOn"));
  reader.textContent = t("settings.fitThePageReader");

  const readerNote = document.createElement("span");
  readerNote.className = "muted";
  readerNote.textContent =
    t("settings.learnsToRepairWhatThe") +
    t("settings.beyondTheCharacterRepairsBelow");

  /*
   * And the reply-style specialist, fitted on the answers the person judged in the chat.
   *
   * Its corpus is the verdicts: an approved answer is an example to answer like, a rejected one is held
   * out and scored against rather than imitated, and the note says so because that is the one fact
   * somebody deciding whether to press it needs. The Learning panel counts that corpus against the bar
   * a fit needs and offers the same button beside the count; this one sits with the other specialists
   * so the Training panel stays the complete list of what this workspace can fit.
   */
  const style = document.createElement("button");
  style.type = "button";
  style.className = "secondary";
  style.dataset.trainStart = "reply-style";
  style.setAttribute("aria-label", t("settings.fitTheReplyStyle2"));
  style.textContent = t("settings.fitTheReplyStyle");

  const styleNote = document.createElement("span");
  styleNote.className = "muted";
  styleNote.textContent = t("settings.learnsHowYouWantAnswers");

  wrap.append(formatter, formatterNote, reasoner, reasonerNote, reader, readerNote, style, styleNote);
  return wrap;
}

/**
 * The two settings that decide whether a fit improves the base model or damages it.
 *
 * Offered because every fit this workspace has run used the recipe's defaults and every one landed
 * just *under* its own baseline — the gate refused them all, correctly, and there was no way to try
 * anything else. Two knobs rather than six: these are the ones that matter for a LoRA, and a form of
 * every hyperparameter would be a form nobody fills in.
 *
 * Both default to "the recipe's own", so the button behaves exactly as it did for anybody who does not
 * touch them. The values offered are the ones worth trying rather than a free-text box: a learning
 * rate is the kind of number where a typo costs half an hour and produces a plausible bad result.
 */
function tuningControls(): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "training-tuning";

  const pick = (
    id: string,
    label: string,
    options: ReadonlyArray<[string, string]>,
    note: string,
  ): void => {
    const field = document.createElement("label");
    field.setAttribute("for", id);
    field.textContent = label;
    const select = document.createElement("select");
    select.id = id;
    for (const [value, text] of options) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = text;
      select.append(option);
    }
    const said = document.createElement("span");
    said.className = "muted";
    said.textContent = note;
    wrap.append(field, select, said);
  };

  pick(
    "train-learning-rate",
    t("settings.learningRate"),
    [
      ["", "The recipe's own (0.0001)"],
      ["0.00002", "0.00002 — gentler, when a fit has been coming out worse than the base"],
      ["0.00005", "0.00005"],
      ["0.0002", "0.0002 — faster, when a fit has barely moved"],
    ],
    t("settings.howFarEachStepMoves"),
  );
  pick(
    "train-iters",
    t("settings.steps"),
    [
      ["", "The recipe's own"],
      ["100", "100 — quicker to find out"],
      ["300", "300"],
      ["600", "600 — for a large corpus"],
    ],
    t("settings.howManyOptimisationStepsTo"),
  );
  return wrap;
}


/**
 * The editor a correction is made in.
 *
 * Opened in place of the row's controls rather than in a dialog, and holding the claim's *whole* text
 * rather than its headline. A correction made against a truncated view is a correction that silently
 * deletes whatever was below the fold — and the rows here are truncated by design, because a store is
 * read by scanning it.
 *
 * The original stays on screen underneath. Correcting a scanned page means reading the recogniser's
 * guess and typing what the page really says, and taking the guess away to make room for the answer
 * removes the thing being corrected.
 */
export function openCorrection(
  row: HTMLElement,
  item: { id: string; text: string; sourcePath?: string | null; names?: string; recognized?: boolean },
): HTMLTextAreaElement {
  const existing = row.querySelector<HTMLElement>("[data-correction]");
  if (existing) {
    // Already open. Focus it rather than stacking a second editor over the first, which would leave two
    // fields disagreeing about the same claim and no way to tell which one Save would use.
    const field = existing.querySelector("textarea");
    field?.focus();
    return field as HTMLTextAreaElement;
  }

  const editor = document.createElement("div");
  editor.className = "correction";
  editor.dataset.correction = item.id;

  /*
   * The page, beside the box asking what it says.
   *
   * Correcting a recognised page means reading the engine's guess and typing what the page really
   * says, and this asked for the second half without showing the page. The daemon has served pictures
   * off this disk since it was written; the passage simply had no path to ask for, because a walked
   * file records a relative name beside a one-way digest of its folder. With the folder written down,
   * it does.
   *
   * The element is added empty and filled when the bytes arrive, so the editor opens at once and a
   * picture that cannot be read leaves an editor rather than a broken frame.
   */
  if (item.sourcePath) {
    const figure = document.createElement("figure");
    figure.className = "correction-page";
    figure.dataset.correctionPage = item.sourcePath;
    const picture = document.createElement("img");
    picture.alt = t("settings.thePageThisWasRead", { value: item.sourcePath.split("/").pop() ?? item.sourcePath });
    picture.hidden = true;
    const caption = document.createElement("figcaption");
    caption.textContent = item.sourcePath;
    figure.append(picture, caption);
    editor.append(figure);
  }

  const label = document.createElement("label");
  label.textContent = t("settings.whatItShouldSay");
  const field = document.createElement("textarea");
  field.value = item.text;
  field.rows = Math.min(16, Math.max(4, item.text.split("\n").length + 1));
  field.dataset.correctionFor = item.id;
  label.append(field);
  editor.append(label);

  const save = document.createElement("button");
  save.type = "button";
  save.dataset.saveCorrection = item.id;
  save.textContent = t("settings.saveCorrection");
  /*
   * And a way to say it was right, which is not a nicety.
   *
   * A confirmation and a correction are both outcomes for a prediction the runtime published, and the
   * calibration panel measures the pair. People press a button to fix something wrong far more often
   * than to bless something right, so a population built only from corrections reports every
   * prediction as refuted and would call this runtime perfectly overconfident about everything.
   *
   * Saving the text unchanged already meant "this is right" and nobody would ever guess that, or do
   * it on purpose. This says so.
   */
  const confirm = document.createElement("button");
  confirm.type = "button";
  confirm.className = "secondary";
  confirm.dataset.confirmClaim = item.id;
  confirm.textContent = t("settings.itIsAlreadyRight");
  confirm.setAttribute("aria-label", t("settings.confirmThisClaimIsCorrect"));
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "secondary";
  cancel.dataset.cancelCorrection = item.id;
  cancel.textContent = t("settings.cancel");

  const note = document.createElement("p");
  note.className = "muted";
  /*
   * What saving does, before it is done. Superseding rather than editing is the store's own discipline
   * and somebody pressing this should know their old claim is kept rather than overwritten — and, for a
   * scanned page, that their answer teaches the recogniser, which is a thing people are entitled to be
   * told before they type into a box.
   */
  // The recogniser's part only where it applies: said under every fact, it was three lines about scans
  // above a correction to a spreadsheet row.
  note.textContent = t("settings.savingReplacesThisClaimWith") + (item.recognized
    ? t("settings.ifItWasReadOff") + t("settings.saysAndTheNextCheck") + t("settings.aConfirmationIsOneChecked")
    : t("settings.checkedAgainstConfidence"));
  editor.append(note);

  /*
   * And Retire, once there is nothing left to save.
   *
   * Emptying the box is how somebody says a fact should not be there at all, and Save refuses an
   * empty correction. The refusal said "retire it" while the only Retire was in Settings, behind a
   * collapsed section; it is offered here, beside Save, as soon as the box is empty, and it asks once
   * more before anything changes, like every Retire.
   */
  const retire = retireControl(item.id, item.names ?? item.text.replace(/\s+/g, " ").trim().slice(0, 60), false, null);
  retire.hidden = item.text.trim() !== "";
  field.addEventListener("input", () => { retire.hidden = field.value.trim() !== ""; });

  const actions = document.createElement("div");
  actions.className = "correction-actions";
  actions.append(save, confirm, cancel, retire);
  editor.append(actions);

  row.append(editor);
  field.focus();
  // At the end, not the start: the common correction is a fix somewhere in the middle or a missing tail,
  // and landing the cursor at character zero means every correction begins by moving it.
  field.setSelectionRange(field.value.length, field.value.length);
  return field;
}

/** Close an open editor, discarding whatever was typed. */
export function closeCorrection(row: HTMLElement): void {
  row.querySelector("[data-correction]")?.remove();
}
