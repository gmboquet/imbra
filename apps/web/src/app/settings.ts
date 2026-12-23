import type { JsonObject } from "@imbra/client-contracts";
import { readHistorySources, renderHistory } from "../history.js";
import { readGroundBinding, renderGround } from "../ground.js";
import { readRecogniser, renderRecogniser } from "../recogniser.js";
import {
  readCommunication,
  readLearning,
  readRouting,
  readSelfTraining,
  readStyleCorpus,
  renderLearning,
  readModelClasses,
} from "../learning.js";
import { readToolPolicy, renderToolPolicy } from "../tool-policy.js";
import { readCalibration, readOntology, renderCalibration, renderOntology } from "../insight.js";
import { summariseDiagnostics } from "../settings-diagnostics.js";
import { readChannels, renderChannels } from "../channels.js";
import { drawIcon, PAUSE_ICON, STOP_ICON } from "../run-control.js";
import { t } from "../i18n.js";
import { exportConfirmation, jobAnnouncement, startableFrom, type TrainingJobRow } from "../admin-model.js";
import { renderCredentials, renderDevices, renderStoredSummary, renderTraining } from "../admin-view.js";
import { install, WorkbenchApp } from "./core.js";
import {
  readArray,
  numberOr,
  nowRFC3339,
  identifier,
  errorMessage,
  REPEATABLE_COMMANDS,
  SLOW_COMMANDS,
} from "./support.js";

/*
 * The Settings view's runtime sections: what the daemon holds and the commands that change it.
 */

declare module "./core.js" {
  interface WorkbenchApp {
    renderAdmin(): void;
    bindAdminCommands(): void;
    adminCommand(commandType: string, payload: JsonObject, said?: { done: string; failed: string }, extensions?: JsonObject): Promise<void>;
    commandAccepted(commandType: string, payload: JsonObject, said?: { done: string; failed: string }, extensions?: JsonObject): Promise<boolean>;
  }
}

install({
  /**
   * The administrative surfaces.
   *
   * Everything here describes daemon-owned state, published through the session's extensions rather
   * than a second transport — a settings screen that reached for its own endpoints would be a second
   * client with its own idea of what is true.
   *
   * Each panel renders empty when a deployment publishes nothing for it, because an empty list is an
   * honest answer and an invented one is not.
   */
  renderAdmin(): void {
    const ext = this.state.session.extensions;

    const credentials = this.root.querySelector<HTMLElement>("#admin-credentials");
    if (credentials) {
      renderCredentials(
        credentials,
        readArray(ext["imbra.app:credentials"]).flatMap((raw) => {
          const c = raw as Record<string, unknown>;
          if (typeof c["provider"] !== "string" || typeof c["variable"] !== "string") return [];
          // `configured` is the daemon's observation. The value never crosses the wire, so the client
          // builds a status from the fact rather than from a secret it was trusted with.
          return [{
            provider: c["provider"],
            variable: c["variable"],
            configured: c["configured"] === true,
            maskedPrefix: typeof c["masked_prefix"] === "string" ? c["masked_prefix"] : null,
            local: c["local"] === true,
          }];
        }),
        readArray(ext["imbra.app:substitutions"]).flatMap((raw) => {
          const sub = raw as Record<string, unknown>;
          if (typeof sub["provider"] !== "string" || typeof sub["asked"] !== "string") return [];
          if (typeof sub["served"] !== "string") return [];
          return [{
            provider: sub["provider"],
            asked: sub["asked"],
            served: sub["served"],
            lastSeen: typeof sub["last_seen"] === "string" ? sub["last_seen"] : "",
            seen: typeof sub["seen"] === "number" ? sub["seen"] : 0,
          }];
        }),
      );
    }

    // Only hosts with a channel directory render bridge bindings.
    const channels = this.root.querySelector<HTMLElement>("#admin-channels");
    if (channels) renderChannels(channels, readChannels(ext["imbra.app:channels"]));

    const devices = this.root.querySelector<HTMLElement>("#admin-devices");
    if (devices) {
      renderDevices(
        devices,
        readArray(ext["imbra.app:devices"]).flatMap((raw) => {
          const d = raw as Record<string, unknown>;
          if (typeof d["device_id"] !== "string") return [];
          return [{
            deviceId: d["device_id"],
            label: typeof d["label"] === "string" ? d["label"] : d["device_id"],
            pairedAt: typeof d["paired_at"] === "string" ? d["paired_at"] : "",
            lastSeenAt: typeof d["last_seen_at"] === "string" ? d["last_seen_at"] : null,
            revoked: d["revoked"] === true,
            effects: Array.isArray(d["effects"]) ? (d["effects"] as string[]) : [],
          }];
        }),
        {
          // What this client speaks is the protocol its bindings were generated against; what the
          // daemon requires it publishes. Absent, they are assumed to agree — asserting a mismatch
          // nobody declared would be worse than saying nothing.
          clientSupports: [this.state.session.schema_version],
          daemonRequires: typeof ext["imbra.app:protocol_required"] === "string"
            ? (ext["imbra.app:protocol_required"] as string)
            : this.state.session.schema_version,
        },
      );
    }

    // Counted here and listed once, in Info › Facts, where each fact is corrected or retired. The
    // count is the store's, not the window the daemon sent; both numbers are in the document.
    const stored = this.root.querySelector<HTMLElement>("#admin-stored");
    if (stored) renderStoredSummary(stored, this.state.knowledge.total_claims ?? this.state.knowledge.claims.length);

    const training = this.root.querySelector<HTMLElement>("#admin-training");
    if (training) {
      const corpus = (ext["imbra.app:corpus"] ?? {}) as Record<string, unknown>;
      renderTraining(
        training,
        {
          total: numberOr(corpus["total"], 0),
          verified: numberOr(corpus["verified"], 0),
          unverified: numberOr(corpus["unverified"], 0),
          unlabelled: numberOr(corpus["unlabelled"], 0),
          // The sentence saying *why* the corpus is not yet enough, which the daemon computes and this
          // wiring dropped on the floor. Without it the panel reads "0 verified of 19" and leaves a
          // reader to guess whether that is a defect, a setting, or simply not enough work done yet —
          // and it is the only line here anybody can act on.
          ...(typeof corpus["diagnosis"] === "string" ? { diagnosis: corpus["diagnosis"] } : {}),
          // The corpus a fit actually runs on, which is not the one counted above it.
          ...(corpus["calls"] && typeof corpus["calls"] === "object"
            ? {
                calls: {
                  total: numberOr((corpus["calls"] as Record<string, unknown>)["total"], 0),
                  succeeded: numberOr((corpus["calls"] as Record<string, unknown>)["succeeded"], 0),
                  failed: numberOr((corpus["calls"] as Record<string, unknown>)["failed"], 0),
                  tasks: numberOr((corpus["calls"] as Record<string, unknown>)["tasks"], 0),
                },
              }
            : {}),
        },
        readArray(ext["imbra.app:training_jobs"]).flatMap((raw) => {
          const j = raw as Record<string, unknown>;
          if (typeof j["job_id"] !== "string") return [];
          return [{
            jobId: j["job_id"],
            recipeId: typeof j["recipe_id"] === "string" ? j["recipe_id"] : j["job_id"],
            status: (j["status"] as TrainingJobRow["status"]) ?? "queued",
            target: j["target"] === "remote" ? "remote" : "local",
            estimatedCost: typeof j["estimated_cost"] === "number" ? j["estimated_cost"] : null,
            metric: typeof j["metric"] === "number" ? j["metric"] : null,
            metricName: typeof j["metric_name"] === "string" ? j["metric_name"] : null,
            heldOut: typeof j["held_out"] === "number" ? j["held_out"] : null,
            // What the gate compared against, as recorded when it ran. Not looked up live: a promoted
            // build is the current incumbent, so a live read makes every winner beat its own score.
            incumbentMetric: typeof j["incumbent_metric"] === "number" ? j["incumbent_metric"] : null,
            promoted: typeof j["promoted"] === "boolean" ? j["promoted"] : null,
            decisionReason: typeof j["decision_reason"] === "string" ? j["decision_reason"] : null,
            error: typeof j["error"] === "string" ? j["error"] : null,
          }];
        }),
        {
        /*
         * What an auditor would have to beat, computed by the daemon on every read and shown to
         * nobody until now. Its own doc says it is published so "is the auditor ready to train" stops
         * being a question somebody has to reason about; the extension was read by no client at all.
         */
        auditor: (() => {
          const a = ext["imbra.app:auditor"];
          if (typeof a !== "object" || a === null) return null;
          const row = a as Record<string, unknown>;
          if (typeof row["verdict"] !== "string") return null;
          return {
            cases: numberOr(row["cases"], 0),
            agreement: typeof row["agreement"] === "number" ? row["agreement"] : null,
            failureRecall: typeof row["failure_recall"] === "number" ? row["failure_recall"] : null,
            ready: row["ready"] === true,
            verdict: row["verdict"],
          };
        })(),
        serving: readArray(ext["imbra.app:serving"]).flatMap((raw) => {
          const r = raw as Record<string, unknown>;
          if (typeof r["specialist"] !== "string") return [];
          return [{
            specialist: r["specialist"],
            adapter: typeof r["adapter"] === "string" ? r["adapter"] : null,
            metric: typeof r["metric"] === "number" ? r["metric"] : 0,
            metricName: typeof r["metric_name"] === "string" ? r["metric_name"] : "metric",
            heldOut: typeof r["held_out"] === "number" ? r["held_out"] : 0,
            // Only a real `false` claims nothing is answering. An older daemon that does not publish
            // this says nothing about it, and inventing "not answering" from an absent field would be
            // a claim this client is not entitled to make.
            ...(r["answering"] === false ? { answering: false as const } : {}),
          }];
        }),
        // What the corpus would support fitting. Published since the corpus panel was written and
        // passed to nothing, so the list the daemon computes has never appeared on a screen.
        nominations: readArray(ext["imbra.app:nominations"]).flatMap((raw) => {
          const n = raw as Record<string, unknown>;
          if (typeof n["persona"] !== "string" || typeof n["model_class"] !== "string") return [];
          return [{
            persona: n["persona"],
            modelClass: n["model_class"],
            because: typeof n["because"] === "string" ? n["because"] : "",
          }];
        }),
        // And how the thing making those proposals has done at making them.
        configurator: (() => {
          const c = ext["imbra.app:configurator"];
          if (!c || typeof c !== "object" || Array.isArray(c)) return null;
          const it = c as Record<string, unknown>;
          return {
            acted: numberOr(it["acted"], 0),
            promoted: numberOr(it["promoted"], 0),
            pending: numberOr(it["pending"], 0),
            accuracy: typeof it["accuracy"] === "number" ? it["accuracy"] : null,
            needed: numberOr(it["needed"], 0),
            verdict: typeof it["verdict"] === "string" ? it["verdict"] : "",
          };
        })(),
        // Whether fitting is possible here at all. A daemon with no trainer nominated says so, and the
        // panel says it back rather than offering a control that can only fail.
        startable: startableFrom(ext["imbra.app:trainer"]),
        },
      );
    }

    /*
     * What the workspace has noticed about the person, and what it concluded.
     *
     * Placed in Settings beside the other things it keeps about them. The record behind it was being
     * written on every run and read by nothing, so somebody's refusals and interruptions accumulated
     * where they could not see them — the panel exists so that stops being true.
     *
     * The three records under it — what the router learns from, how the person writes, which answers
     * they judged — each come from their own extension, so a daemon that publishes none of them is
     * shown as publishing none rather than as having found nothing. Fitting the router and fitting the
     * reply-style specialist are the two controls among them; both go through adminCommand so they are
     * announced like every other button here.
     */
    const learning = this.root.querySelector<HTMLElement>("#admin-learning");
    // Routing has a section of its own beside this one, so each can be opened without the other.
    const routingHost = this.root.querySelector<HTMLElement>("#admin-routing");
    if (learning) {
      renderLearning(learning, readLearning(ext["imbra.app:learning"]), {
        ...(routingHost ? { routingHost } : {}),
        modelClasses: readModelClasses(ext["imbra.app:model_classes"]),
        saveModelClasses: (classes) => void this.adminCommand("config.model_classes.set", { ...classes }),
        routing: readRouting(ext["imbra.app:routing"]),
        communication: readCommunication(ext["imbra.app:communication"]),
        styleCorpus: readStyleCorpus(ext["imbra.app:style_corpus"]),
        fitRouter: (forClass) => void this.adminCommand("routing.fit", forClass ? { for_class: forClass } : {}),
        // The replies nobody has judged, listed under Routing where the shortfall is stated.
        judgeReply: (runId, delivered) => this.sendVerdict(runId, delivered, "learning_panel"),
        // A reply that should teach nothing, such as a test: out of the queue, and never labelled.
        setAside: (runId) => this.commandAccepted("feedback.set_aside", { run_id: runId },
          { done: t("settings.leftOutDone"), failed: t("settings.leftOutFailed") }, { "imbra.app:verdict_origin": "learning_panel" }),
        // Whether routing now and then tries a class it passed over, written into the daemon's configuration.
        setRoutingTrials: (trials) => this.commandAccepted("config.routing_trials.set", { trials }),
        selfTraining: readSelfTraining(ext["imbra.app:self_training"]),
        // The same command the Training panel's button sends, so it is gated, keyed and announced
        // identically; only the specialist named differs.
        fitStyle: () => void this.adminCommand("training.start", { specialist: "reply-style", base_model: this.trainingBase }),
        styleStartable: startableFrom(ext["imbra.app:trainer"]),
      });
    }

    const history = this.root.querySelector<HTMLElement>("#admin-history");
    if (history) {
      const scrapedAt = ext["imbra.app:history_scraped_at"];
      renderHistory(
        history,
        readHistorySources(ext["imbra.app:history"]),
        typeof scrapedAt === "string" ? scrapedAt : null,
      );
    }

    /*
     * What reads the words out of scans, and whether it has ever been checked.
     *
     * Beside the folder panel because that is where recognised passages come from. A stored claim that
     * says "the engine put this page at 86%" is only worth reading if somebody can find out what this
     * engine's 86% has actually been worth here.
     */
    const recogniser = this.root.querySelector<HTMLElement>("#admin-recogniser");
    if (recogniser) renderRecogniser(recogniser, readRecogniser(ext["imbra.app:recogniser"]));

    /*
     * Binding a measurement's own space to words.
     *
     * The one modality with no description route: nothing can look at sixty-four numbers per pixel and
     * say what it is. The daemon published this row saying "with a map fitted here" whenever an
     * embedding model was installed, which asserted a fit that had never happened — the module that
     * fits them was imported by nothing but its own test.
     */
    const ground = this.root.querySelector<HTMLElement>("#admin-ground");
    if (ground) renderGround(ground, readGroundBinding(ext["imbra.app:ground_binding"]));

    const toolPolicy = this.root.querySelector<HTMLElement>("#admin-tool-policy");
    if (toolPolicy) renderToolPolicy(toolPolicy, readToolPolicy(ext["imbra.app:tool_policy"]));

    /*
     * A fit that finishes says so, wherever the reader happens to be.
     *
     * Announced from the polled document rather than from the command that started it, because the
     * two are minutes apart and the window may have been left. The verdict travels with it: "it
     * finished" without "and the gate refused it" would be the wrong half of the news.
     */
    for (const raw of readArray(ext["imbra.app:training_jobs"])) {
      const job = raw as Record<string, unknown>;
      const id = typeof job["job_id"] === "string" ? job["job_id"] : null;
      const status = typeof job["status"] === "string" ? job["status"] : null;
      if (!id || !status) continue;
      const before = this.jobStates.get(id);
      this.jobStates.set(id, status);
      const news = jobAnnouncement(before, {
        status,
        promoted: typeof job["promoted"] === "boolean" ? job["promoted"] : null,
        decisionReason: typeof job["decision_reason"] === "string" ? job["decision_reason"] : null,
        error: typeof job["error"] === "string" ? job["error"] : null,
      });
      if (news) this.announce(news.message, news.error);
    }

    // Whether the confidence numbers on every claim in this app may be quoted or only compared. It
    // sits in Settings beside the other things this workspace measures about itself.
    const calibration = this.root.querySelector<HTMLElement>("#admin-calibration");
    if (calibration) renderCalibration(calibration, readCalibration(ext["imbra.app:calibration"]), { headed: false });

    // What the store is about, in the Knowledge view rather than in Settings: it is a fact about the
    // knowledge, and it is the first thing worth knowing when opening that panel.
    const ontology = this.root.querySelector<HTMLElement>("#knowledge-ontology");
    if (ontology) renderOntology(ontology, readOntology(ext["imbra.app:ontology"]));

    // Each diagnostic section in Advanced runtime settings says where it stands while it is closed.
    summariseDiagnostics(this.root);
    this.bindAdminCommands();
  },

  /**
   * The commands the admin panels offer.
   *
   * Bound after each render because the controls are rebuilt each time. Every one is a command
   * envelope through the gateway — the client asks, and the platform decides whether it may.
   *
   * A destructive control confirms against the warning the model computed rather than a generic
   * prompt: "are you sure" teaches people to click yes, while naming what will break does not.
   */
  bindAdminCommands(): void {
    /*
     * Throwing out a conclusion the runtime drew about you.
     *
     * Unconfirmed, unlike Retire. Withdrawing costs nothing and destroys nothing — the observations
     * behind it stay on disk, and the person can always refuse the same proposal again — so a
     * two-press confirmation here would be friction guarding a door that does not lock.
     */
    /*
     * Fitting a specialist, and undoing one.
     *
     * Both go through the same command envelope every other admin control uses. Starting is accepted
     * and runs in the daemon for minutes, so there is nothing to await here -- the job appears in the
     * panel as `running` on the next read, which is also what makes it survive this window closing.
     */
    this.root.querySelectorAll<HTMLButtonElement>("[data-train-start]").forEach((button) => {
      button.addEventListener("click", () => {
        /*
         * What to tune, when somebody has chosen something.
         *
         * Every fit this workspace has run used the recipe's defaults, and every one has landed just
         * under its own baseline — 0.2533 against 0.2667 for the formatter, 0.14 against 0.2667 for
         * the reasoner. The gate refused both, correctly, and there was no way to try anything else.
         * The two knobs offered are the two that decide whether a LoRA improves a base model or
         * damages it; the daemon refuses anything outside its own bounds rather than clamping.
         */
        const rate = this.root.querySelector<HTMLSelectElement>("#train-learning-rate")?.value ?? "";
        const iters = this.root.querySelector<HTMLSelectElement>("#train-iters")?.value ?? "";
        const tuning: Record<string, number> = {};
        if (rate !== "") tuning["learning_rate"] = Number(rate);
        if (iters !== "") tuning["iters"] = Number(iters);
        void this.adminCommand("training.start", {
          specialist: button.dataset["trainStart"] ?? "tool-call-formatter",
          // Named by the client because the base is a choice about this machine's hardware. The
          // daemon refuses a name it cannot load rather than quietly substituting one.
          base_model: this.trainingBase,
          ...(Object.keys(tuning).length > 0 ? { hyperparameters: tuning } : {}),
        });
      });
    });
    /*
     * Closing a bridge, which is the point of showing it.
     *
     * No confirmation: closing is the recoverable direction — it stops a remote conversation reaching
     * this machine, and a binding can be made again. A prompt here would be asking somebody to
     * reconsider withdrawing consent.
     */
    this.root.querySelectorAll<HTMLButtonElement>("[data-revoke-channel]").forEach((button) => {
      button.addEventListener("click", () => {
        const [channel, ...rest] = (button.dataset["revokeChannel"] ?? "").split(":");
        if (!channel || rest.length === 0) return;
        void this.adminCommand("channel.revoke", { channel, conversation_id: rest.join(":") });
      });
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-rebuild-corpus]").forEach((button) => {
      button.addEventListener("click", () => void this.adminCommand("corpus.rebuild", {}));
    });
    /*
     * Stopping a run.
     *
     * The session has honoured an abort signal since it was written and nothing ever sent one, so a
     * run that had started could not be stopped by anybody — including the person watching it search
     * the wrong directory. No confirmation: stopping is the recoverable direction, and a confirmation
     * in front of it is a second thing to do at the moment somebody wants one thing to stop.
     */
    const stop = this.root.querySelector<HTMLButtonElement>("#messenger-stop");
    if (stop) drawIcon(stop, STOP_ICON);
    // The composer survives settings redraws. Bind once instead of accumulating one
    // stop request per background refresh (hundreds on a long research run).
    if (stop && stop.dataset["stopBound"] !== "true") {
      stop.dataset["stopBound"] = "true";
      stop.addEventListener("click", () => {
      if (stop.disabled) return;
      if (this.durableChat?.enabled()) { this.durableChat.stop(); return; }
      void this.stopRun();
      });
    }
    /*
     * Holding a run between steps, and letting it go on.
     *
     * The run decides when a pause is in effect — at its next step boundary — so the button shows what
     * the daemon publishes rather than what was pressed. `pauseRequested` only bridges the round trip,
     * so the icon does not flicker back while the request is on its way.
     */
    const pause = this.root.querySelector<HTMLButtonElement>("#messenger-pause");
    if (pause) {
      drawIcon(pause, PAUSE_ICON);
      if (pause.dataset["pauseBound"] !== "true") {
        pause.dataset["pauseBound"] = "true";
        pause.addEventListener("click", () => { if (!pause.disabled) void this.togglePause(); });
      }
    }
    // Where models are added and removed. Settings keeps their credentials and Resources the models, and
    // "Model connections" here was a dead end for somebody looking to add one.
    this.root.querySelectorAll<HTMLButtonElement>("[data-open-models]").forEach((button) => {
      button.addEventListener("click", () => {
        this.showView("resources");
        const models = [...this.root.querySelectorAll<HTMLElement>("#panel-resources h3")].find((heading) => heading.textContent?.trim() === t("connections.models"));
        models?.scrollIntoView({ block: "start" });
      });
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-measure-recogniser]").forEach((button) => {
      button.addEventListener("click", () => void this.adminCommand("optical.measure", {}));
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-fit-ground]").forEach((button) => {
      // Repeatable and slow: it samples every named place out of a tile that may be tens of megabytes,
      // and running it again after more ground is indexed is the ordinary case.
      button.addEventListener("click", () => void this.adminCommand("ground.fit", {}));
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-import-history]").forEach((button) => {
      button.addEventListener("click", () => void this.adminCommand("history.import", { max_sessions: 25 }));
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-export-corpus]").forEach((button) => {
      button.addEventListener("click", () => void this.adminCommand("corpus.export", {}));
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-import-corpus]").forEach((button) => {
      button.addEventListener("click", () => {
        const field = this.root.querySelector<HTMLInputElement>("#bundle-path");
        const path = field?.value.trim() ?? "";
        // Refused here rather than sent as an empty string, so the message names what is missing
        // instead of the daemon answering "path is required" about a field the person can see.
        if (path === "") {
          this.announce("Give the path to a bundle file on this machine.", true);
          field?.focus();
          return;
        }
        void this.adminCommand("corpus.import", { path });
      });
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-rollback]").forEach((button) => {
      button.addEventListener("click", () => {
        void this.adminCommand("training.rollback", { specialist: button.dataset["rollback"] ?? "" });
      });
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-withdraws]").forEach((button) => {
      button.addEventListener("click", () => {
        void this.adminCommand("feedback.withdraw", { preference: button.dataset["withdraws"] ?? "" });
      });
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-revoke]").forEach((button) => {
      button.addEventListener("click", () => {
        void this.adminCommand("device.revoke", { device_id: button.dataset["revoke"] ?? "" });
      });
    });
    /*
     * Retiring a stored fact is handled where the facts are listed, in Info › Facts, by delegation
     * (`retireFromList` and `pressRetire`): two presses keyed by the fact, disarmed when the view
     * changes. It was bound here after every render to Settings' own copy of the list.
     *
     * Correcting a stored claim is handled by `handleCorrection`, delegated once to each list that
     * offers it — not bound here, after every render, to whatever correction controls the page holds.
     *
     * Bound here it missed the editor's own buttons, which are created after the binding: Save did
     * nothing until the next redraw, and after it a single press sent the correction twice, because the
     * list is frozen while an editor is open and each redraw bound the same Save again. "It is already
     * right" was never bound in Settings at all.
     */
    this.root.querySelectorAll<HTMLButtonElement>("[data-promote]").forEach((button) => {
      button.addEventListener("click", () => {
        void this.adminCommand("model.promote", { job_id: button.dataset["promote"] ?? "" });
      });
    });
  },

  async adminCommand(
    commandType: string,
    payload: JsonObject,
    said?: { done: string; failed: string },
    /** This client's own facts about the command, in its namespace; see `sendVerdict`. */
    extensions: JsonObject = {},
  ): Promise<void> {
    await this.commandAccepted(commandType, payload, said, extensions);
  },

  /**
   * `adminCommand`, saying whether the command was accepted, for a caller whose next step depends on
   * it: the graph's card forgets a retired fact only once the store has. Failures are announced here
   * either way, so a caller that only fires and forgets needs nothing more.
   */
  async commandAccepted(
    commandType: string,
    payload: JsonObject,
    said?: { done: string; failed: string },
    extensions: JsonObject = {},
  ): Promise<boolean> {
    this.busy(true);
    try {
      const scope = this.state.session.authority.writable_scopes[0];
      if (!scope) {
        this.announce("This session has no writable project scope.", true);
        return false;
      }
      const commandID = identifier("command");
      await this.gateway.submitCommand({
        schema_version: "1.0.0",
        command_id: commandID,
        client_request_id: identifier("web"),
        /*
         * Keyed on the command itself, so a retry after a lost response cannot apply twice — most of
         * these are destructive, and a duplicate revoke or delete is not recoverable by asking again.
         *
         * The exception is the handful that exist *to* be run again. The daemon returns the cached
         * receipt for a key it has already seen, so a content-derived key made "Check it again" and
         * "Rebuild" no-ops on the second press for the life of the daemon: the button reported
         * success, the panel did not change, and nothing said why. Those carry the command id, which
         * is fresh each press, so pressing twice runs twice — which is what each of them promises,
         * and each is safe to repeat because each de-duplicates or overwrites what it produces.
         */
        idempotency_key: REPEATABLE_COMMANDS.has(commandType)
          ? `${commandType}:${commandID}`
          : `${commandType}:${JSON.stringify(payload)}`,
        command_type: commandType,
        target_id: this.state?.problem?.problem_id ?? null,
        scope,
        payload,
        authority: this.state.session.authority,
        issued_at: nowRFC3339(),
        // Long enough for the slow ones. Measuring the recogniser renders and re-reads sixteen pages,
        // which takes about fifty seconds here and would take longer on a slower machine or a larger
        // corpus — a sixty-second deadline on it was a claim that happened to be true on this laptop.
        deadline: new Date(Date.now() + (SLOW_COMMANDS.has(commandType) ? 600_000 : 60_000))
          .toISOString()
          .replace(/\.\d{3}Z$/, "Z"),
        expected_revision: this.state.program.revision,
        extensions: { "imbra.app:surface": "web", ...extensions },
      });
      // Re-read rather than patching local state: the platform decides what happened, and a client
      // that guessed the result would show something nobody committed to.
      this.state = await this.gateway.getWorkbench();
      this.render();
      // A specific sentence where the re-read state can produce one. The general one below is a
      // floor, not a preference: "written somewhere on this machine" leaves somebody hunting for a
      // file whose path the daemon has already published.
      const specific =
        commandType === "corpus.export" ? exportConfirmation(this.state.event_page?.events ?? []) : null;
      this.announce(specific ?? said?.done ?? WorkbenchApp.SAID[commandType]?.done ?? `${commandType} accepted.`);
      return true;
    } catch (error) {
      this.announce(
        errorMessage(error, said?.failed ?? WorkbenchApp.SAID[commandType]?.failed ?? `${commandType} failed.`),
        true,
      );
      return false;
    } finally {
      this.busy(false);
    }
  },
});
