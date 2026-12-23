import { chip, element, emptyState, label, type PanelDefinition } from "./panel-frame.js";
import { t } from "./i18n.js";
import {
  filterSpatialEvidence,
  spatialEvidenceOf,
  type SpatialClaimEvidence,
  type SpatialEvidenceFilter,
  type SpatialLayerEvidence,
} from "./spatial-evidence.js";
import type {
  SmartGisAcceptedConnection,
  SmartGisAnalysisInput,
  SmartGisAnalysisReceipt,
  SmartGisStatus,
  SmartGisVerificationRequestReceipt,
} from "./smartgis.js";

interface SmartGisPanelBinding {
  analyze?: (input: SmartGisAnalysisInput) => Promise<SmartGisAnalysisReceipt>;
  status?: () => Promise<SmartGisStatus>;
  check?: () => Promise<SmartGisAcceptedConnection>;
  requestEmailCode?: (email: string) => Promise<SmartGisVerificationRequestReceipt>;
  completeEmailLogin?: (email: string, code: string) => Promise<SmartGisAcceptedConnection>;
}

/** A SmartGIS-style catalogue for navigating the map evidence already admitted to an Imbra run. */
export const spatialEvidencePanel: PanelDefinition = {
  type: "spatial-evidence",
  get name() { return `${t("panel.map")} · ${t("panel.evidence")}`; },
  minWidth: 280,
  minHeight: 200,
  expresses: ["call", "claim", "region"],
  mount(body, context) {
    const toolbar = element("div", "wb-toolbar");
    const stage = element("div", "wb-stage wb-claims");
    const smartgis = smartGisBinding(context.params["smartgis"]);
    const workspace = smartGisWorkspaceLauncher();
    body.append(workspace.launcher);
    if (smartgis.analyze) body.append(analysisForm(context, { ...smartgis, analyze: smartgis.analyze }));
    body.append(toolbar, stage);

    if (context.run === null) {
      stage.append(emptyState(t("geoscience.noRunIsLoaded")));
      return { subtitle: () => t("smartgis.subtitleNoRun"), destroy: workspace.destroy };
    }

    const items = spatialEvidenceOf(context.run);
    if (items.length === 0) {
      stage.append(emptyState(t("geoscience.noGeoreferencedLayersInThis")));
      return { subtitle: () => t("smartgis.subtitleNone"), destroy: workspace.destroy };
    }

    const search = document.createElement("input");
    search.type = "search";
    search.className = "wb-input";
    search.placeholder = t("smartgis.search");
    search.setAttribute("aria-label", t("smartgis.searchLabel"));

    const filter = document.createElement("select");
    filter.className = "wb-select";
    filter.setAttribute("aria-label", t("smartgis.filterLabel"));
    for (const [value, text] of [
      ["all", t("smartgis.filterAll")],
      ["layers", t("smartgis.filterLayers")],
      ["claims", t("smartgis.filterClaims")],
      ["attention", t("smartgis.filterAttention")],
    ] as const) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = text;
      filter.append(option);
    }
    const initial = readFilter(context.params["filter"]);
    filter.value = initial;
    toolbar.append(label("show"), filter, search);

    let showing = initial;
    let visible = items;
    const paint = (): void => {
      visible = filterSpatialEvidence(items, showing, search.value);
      stage.replaceChildren();
      if (visible.length === 0) {
        stage.append(emptyState(t("smartgis.noMatch", { query: search.value.trim() })));
        return;
      }
      for (const item of visible) {
        stage.append(item.type === "layer" ? layerRow(item, context) : claimRow(item, context));
      }
    };

    filter.addEventListener("change", () => {
      showing = readFilter(filter.value);
      context.setParams({ ...context.params, filter: showing });
      paint();
    });
    search.addEventListener("input", paint);
    paint();

    return {
      subtitle: () => {
        const layers = items.filter((item) => item.type === "layer").length;
        const linked = items.filter((item) => item.type === "claim" && item.layerIDs.length > 0).length;
        return t("smartgis.subtitle", { layers, claims: linked });
      },
      compact: () => t("smartgis.compact", { count: visible.length }),
      react: (selection) => {
        for (const row of stage.querySelectorAll<HTMLElement>(".wb-claim")) {
          row.classList.toggle(
            "is-selected",
            (selection?.kind === "call" && row.dataset["callId"] === selection.callID) ||
              (selection?.kind === "claim" && row.dataset["claimId"] === selection.claimID),
          );
        }
      },
      destroy: workspace.destroy,
    };
  },
};

const SMARTGIS_WORKSPACE_URL = "https://zero2xlab.zero2x.org.cn/smart-gis/v1/index.html?lang=en";
const ZERO2X_LOGIN_URL = "https://zero2xlab.zero2x.org.cn/en/universal-login?appCode=geogpt";

/**
 * Keep the complete SmartGIS interaction in Imbra while retaining the remote origin as a hard
 * credential boundary. Desktop uses a first-party, origin-allowlisted Imbra webview so login works;
 * browser builds use the fallback frame. Neither path reads remote cookies or admits page content to
 * the research record; only a separately authorized structured bridge result is admitted.
 */
function smartGisWorkspaceLauncher(): { launcher: HTMLElement; destroy(): void } {
  const launcher = element("section", "wb-smartgis-workspace-launcher");
  const copy = element("span", "wb-note", t("smartgis.launcherCopy"));
  const open = element("button", "wb-bar-button", t("smartgis.open")) as HTMLButtonElement;
  const nativeSignIn = element("button", "wb-bar-button", t("smartgis.signIn")) as HTMLButtonElement;
  open.type = "button";
  nativeSignIn.type = "button";
  launcher.append(copy, nativeSignIn, open);
  let overlay: HTMLElement | null = null;
  const nativeInvoke = (globalThis as {
    __TAURI__?: { core?: { invoke?: (command: string) => Promise<unknown> } };
  }).__TAURI__?.core?.invoke;
  nativeSignIn.hidden = typeof nativeInvoke !== "function";
  nativeSignIn.addEventListener("click", () => {
    if (typeof nativeInvoke !== "function") return;
    nativeSignIn.disabled = true;
    copy.textContent = t("smartgis.openingSignIn");
    void nativeInvoke("open_smartgis_login")
      .then(() => {
        copy.textContent = t("smartgis.signInWindow");
      })
      .catch((error: unknown) => {
        copy.textContent = error instanceof Error ? error.message : t("smartgis.signInFailed");
      })
      .finally(() => { nativeSignIn.disabled = false; });
  });

  const hide = (): void => {
    if (!overlay) return;
    overlay.hidden = true;
    document.body.classList.remove("wb-smartgis-browser-open");
    document.removeEventListener("keydown", onKeydown);
    open.textContent = t("smartgis.resume");
    open.focus();
  };
  const destroy = (): void => {
    if (!overlay) return;
    overlay.querySelector("iframe")?.setAttribute("src", "about:blank");
    overlay.remove();
    overlay = null;
    document.body.classList.remove("wb-smartgis-browser-open");
    document.removeEventListener("keydown", onKeydown);
  };
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") hide();
  };
  open.addEventListener("click", () => {
    if (typeof nativeInvoke === "function") {
      open.disabled = true;
      copy.textContent = t("smartgis.openingWindow");
      void nativeInvoke("open_smartgis_workspace")
        .then(() => {
          open.textContent = t("smartgis.resume");
          copy.textContent = t("smartgis.windowOpen");
        })
        .catch((error: unknown) => {
          copy.textContent = error instanceof Error ? error.message : t("smartgis.openFailed");
        })
        .finally(() => { open.disabled = false; });
      return;
    }
    if (overlay) {
      overlay.hidden = false;
      document.body.classList.add("wb-smartgis-browser-open");
      document.addEventListener("keydown", onKeydown);
      overlay.querySelector<HTMLButtonElement>(".wb-smartgis-browser-bar button")?.focus();
      return;
    }
    const surface = element("section", "wb-smartgis-browser");
    surface.setAttribute("role", "dialog");
    surface.setAttribute("aria-modal", "true");
    surface.setAttribute("aria-label", t("smartgis.dialogLabel"));
    const bar = element("header", "wb-smartgis-browser-bar");
    const title = element("div", "wb-smartgis-browser-title", t("smartgis.dialogTitle"));
    title.append(element("span", "wb-note", t("smartgis.dialogCopy")));
    const actions = element("div", "wb-smartgis-browser-actions");
    const focus = document.createElement("select");
    focus.className = "wb-select";
    focus.setAttribute("aria-label", t("smartgis.focusLabel"));
    for (const [value, text] of [["all", t("smartgis.focusAll")], ["data", t("smartgis.focusData")], ["conversation", t("smartgis.focusConversation")], ["map", t("smartgis.focusMap")]]) {
      focus.append(new Option(text, value));
    }
    focus.value = "map";
    const zoom = document.createElement("select");
    zoom.className = "wb-select";
    zoom.setAttribute("aria-label", t("smartgis.scaleLabel"));
    for (const [value, text] of [["1", "100%"], ["1.25", "125%"], ["1.5", "150%"]]) {
      zoom.append(new Option(text, value));
    }
    zoom.value = "1.5";
    let workspaceFocus = focus.value;
    let workspaceZoom = zoom.value;
    const signIn = element("button", "wb-bar-button", t("smartgis.switchAccount")) as HTMLButtonElement;
    signIn.type = "button";
    const returnToSmartGis = element("button", "wb-bar-button", t("smartgis.returnToSmartGis")) as HTMLButtonElement;
    returnToSmartGis.type = "button";
    const dismiss = element("button", "wb-bar-button", t("smartgis.backToEvidence")) as HTMLButtonElement;
    dismiss.type = "button";
    dismiss.addEventListener("click", hide);
    actions.append(focus, zoom, signIn, returnToSmartGis, dismiss);
    bar.append(title, actions);
    const loading = element("p", "wb-note wb-smartgis-browser-status", t("smartgis.loading"));
    loading.setAttribute("role", "status");
    const frame = document.createElement("iframe");
    frame.className = "wb-smartgis-browser-frame";
    frame.title = t("smartgis.frameTitle");
    frame.referrerPolicy = "strict-origin-when-cross-origin";
    frame.src = SMARTGIS_WORKSPACE_URL;
    const viewport = element("div", "wb-smartgis-browser-viewport");
    const present = (): void => {
      viewport.dataset["focus"] = focus.value;
      viewport.style.setProperty("--smartgis-zoom", zoom.value);
    };
    focus.addEventListener("change", () => {
      if (focus.value === "all") zoom.value = "1";
      else if (zoom.value === "1") zoom.value = "1.5";
      present();
    });
    zoom.addEventListener("change", present);
    present();
    signIn.addEventListener("click", () => {
      workspaceFocus = focus.value;
      workspaceZoom = zoom.value;
      focus.value = "all";
      zoom.value = "1";
      present();
      loading.textContent = t("smartgis.signInHere");
      frame.src = ZERO2X_LOGIN_URL;
    });
    returnToSmartGis.addEventListener("click", () => {
      focus.value = workspaceFocus;
      zoom.value = workspaceZoom;
      present();
      loading.textContent = t("smartgis.returning");
      frame.src = SMARTGIS_WORKSPACE_URL;
    });
    frame.addEventListener("load", () => {
      if (frame.src.startsWith(SMARTGIS_WORKSPACE_URL)) {
        loading.textContent = t("smartgis.loaded");
      }
    });
    viewport.append(frame);
    surface.append(bar, loading, viewport);
    document.body.append(surface);
    overlay = surface;
    document.body.classList.add("wb-smartgis-browser-open");
    document.addEventListener("keydown", onKeydown);
    dismiss.focus();
  });
  return { launcher, destroy };
}

function smartGisBinding(raw: unknown): SmartGisPanelBinding {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as SmartGisPanelBinding)
    : {};
}

/** Analysis is user intent; the daemon performs and records the external call on the current run. */
function analysisForm(
  context: Parameters<PanelDefinition["mount"]>[1],
  binding: SmartGisPanelBinding & { analyze: NonNullable<SmartGisPanelBinding["analyze"]> },
): HTMLElement {
  const details = element("details", "wb-smartgis");
  const summary = element("summary", "wb-sketch-label", t("smartgis.explore"));
  const form = element("form", "wb-smartgis-form");
  const instruction = document.createElement("textarea");
  instruction.className = "wb-input";
  instruction.rows = 3;
  instruction.maxLength = 32_000;
  instruction.required = true;
  instruction.placeholder = t("smartgis.instruction");
  instruction.setAttribute("aria-label", t("smartgis.instructionLabel"));
  const tool = document.createElement("input");
  tool.className = "wb-input";
  tool.maxLength = 128;
  tool.placeholder = t("smartgis.tool");
  tool.setAttribute("aria-label", t("smartgis.toolLabel"));
  const submit = element("button", "wb-bar-button", t("smartgis.run")) as HTMLButtonElement;
  submit.type = "submit";
  submit.disabled = binding.check !== undefined || binding.completeEmailLogin !== undefined;
  const connection = element("p", "wb-note", t("smartgis.unchecked"));
  connection.setAttribute("role", "status");
  connection.setAttribute("aria-live", "polite");
  const check = element("button", "wb-bar-button", t("smartgis.test")) as HTMLButtonElement;
  check.type = "button";
  check.hidden = binding.check === undefined;
  const status = element("p", "wb-note");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  form.append(connection, check, instruction, tool, submit, status);
  details.append(summary, form);

  const showReadiness = (value: SmartGisStatus): void => {
    if (!value.credential_present) connection.textContent = t("smartgis.noCredential");
    else if (!value.identity_present) connection.textContent = t("smartgis.noIdentity");
    else connection.textContent = t("smartgis.untested");
  };
  if (binding.status) {
    void binding.status().then(showReadiness).catch(() => {
      connection.textContent = t("smartgis.stateUnavailable");
    });
  }
  check.addEventListener("click", () => {
    if (!binding.check) return;
    check.disabled = true;
    connection.textContent = t("smartgis.checking");
    void binding.check().then(() => {
      connection.textContent = t("smartgis.accepted");
      submit.disabled = false;
    }).catch(() => {
      connection.textContent = t("smartgis.rejected");
    }).finally(() => {
      check.disabled = false;
    });
  });

  if (binding.requestEmailCode && binding.completeEmailLogin) {
    form.insertBefore(emailLogin({
      ...binding,
      requestEmailCode: binding.requestEmailCode,
      completeEmailLogin: binding.completeEmailLogin,
    }, connection, submit), instruction);
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!form.reportValidity() || context.run === null) return;
    const requestID = typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `request-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const session = typeof context.params["smartgisSessionID"] === "string"
      ? context.params["smartgisSessionID"] as string
      : undefined;
    submit.disabled = true;
    instruction.disabled = true;
    tool.disabled = true;
    status.textContent = t("smartgis.analyzing");
    void binding.analyze({
      run_id: context.run.runID,
      request_id: requestID,
      instruction: instruction.value.trim(),
      ...(tool.value.trim() ? { tool: tool.value.trim() } : {}),
      ...(session ? { session_id: session } : {}),
    }).then((receipt) => {
      context.setParams({ ...context.params, smartgisSessionID: receipt.result.session_id });
      const layers = Array.isArray(receipt.result.map_layers) ? receipt.result.map_layers.length : 0;
      const answer = receipt.result.answer || t("smartgis.finished");
      status.textContent = receipt.result.status === "success"
        ? layers ? t("smartgis.layersAttached", { answer, count: layers }) : answer
        : receipt.result.error ?? t("smartgis.analysisFailed");
      if (layers > 0) context.reveal("map");
    }).catch((error: unknown) => {
      status.textContent = error instanceof Error ? error.message : t("smartgis.analysisNotStarted");
    }).finally(() => {
      submit.disabled = false;
      instruction.disabled = false;
      tool.disabled = false;
    });
  });
  return details;
}

function emailLogin(
  binding: SmartGisPanelBinding & {
    requestEmailCode: NonNullable<SmartGisPanelBinding["requestEmailCode"]>;
    completeEmailLogin: NonNullable<SmartGisPanelBinding["completeEmailLogin"]>;
  },
  connection: HTMLElement,
  analysis: HTMLButtonElement,
): HTMLElement {
  const details = element("details", "wb-smartgis-login");
  details.append(element("summary", "wb-sketch-label", t("smartgis.bridge")));
  const controls = element("div", "wb-smartgis-login-controls");
  const email = document.createElement("input");
  email.type = "email";
  email.autocomplete = "email";
  email.required = true;
  email.className = "wb-input";
  email.placeholder = t("smartgis.email");
  email.setAttribute("aria-label", t("smartgis.email"));
  const code = document.createElement("input");
  code.type = "text";
  code.autocomplete = "one-time-code";
  code.inputMode = "numeric";
  code.pattern = "[0-9]{4,8}";
  code.maxLength = 8;
  code.className = "wb-input";
  code.placeholder = t("smartgis.code");
  code.setAttribute("aria-label", t("smartgis.codeLabel"));
  const consent = document.createElement("input");
  consent.type = "checkbox";
  const consentLabel = element("label", "wb-note");
  consentLabel.append(consent, document.createTextNode(` ${t("smartgis.consent")}`));
  const request = element("button", "wb-bar-button", t("smartgis.sendCode")) as HTMLButtonElement;
  request.type = "button";
  const connect = element("button", "wb-bar-button", t("smartgis.connect")) as HTMLButtonElement;
  connect.type = "button";
  controls.append(email, code, consentLabel, request, connect);
  details.append(controls);

  const ready = (): boolean => {
    if (!consent.checked) {
      connection.textContent = t("smartgis.confirmConsent");
      return false;
    }
    if (!email.reportValidity()) return false;
    return true;
  };
  request.addEventListener("click", () => {
    if (!ready()) return;
    request.disabled = true;
    connection.textContent = t("smartgis.requesting");
    void binding.requestEmailCode(email.value).then(() => {
      connection.textContent = t("smartgis.codeSent");
      code.focus();
    }).catch((error: unknown) => {
      connection.textContent = error instanceof Error ? error.message : t("smartgis.codeNotSent");
    }).finally(() => { request.disabled = false; });
  });
  connect.addEventListener("click", () => {
    if (!ready() || !code.reportValidity() || !code.value.trim()) return;
    connect.disabled = true;
    connection.textContent = t("smartgis.signingIn");
    void binding.completeEmailLogin(email.value, code.value).then(() => {
      code.value = "";
      connection.textContent = t("smartgis.bridgeConnected");
      analysis.disabled = false;
      details.open = false;
    }).catch((error: unknown) => {
      connection.textContent = error instanceof Error ? error.message : t("smartgis.codeRejected");
    }).finally(() => { connect.disabled = false; });
  });
  return details;
}

function layerRow(
  item: SpatialLayerEvidence,
  context: Parameters<PanelDefinition["mount"]>[1],
): HTMLElement {
  const row = element("div", "wb-claim");
  row.dataset["layerId"] = item.id;
  if (item.callID !== null) row.dataset["callId"] = item.callID;
  row.append(chip(item.kind.toUpperCase()));
  if (item.placement === "unplaced") row.append(chip("UNPLACED", "bad"));
  else if (item.validation === "unvalidated") row.append(chip("UNVALIDATED", "warn"));
  else if (item.validation === "validated") row.append(chip("VALIDATED", "good"));
  else row.append(chip("SOURCE"));

  const description = element("span", "wb-claim-text");
  description.append(element("span", "wb-sketch-label", item.title));
  description.append(
    element(
      "span",
      "wb-note",
      [item.crs ?? t("smartgis.noCrs"), item.extent, item.callID ?? t("smartgis.noCall")].filter(Boolean).join(" · "),
    ),
  );
  row.append(description);

  const open = element("button", "wb-link", t("panel.map"));
  open.setAttribute("type", "button");
  open.addEventListener("click", () => {
    if (item.callID !== null) context.bus.publish({ kind: "call", callID: item.callID }, context.instanceID);
    else if (item.bounds !== null && item.crs !== null) {
      context.bus.publish({ kind: "region", bbox: item.bounds, crs: item.crs }, context.instanceID);
    }
    context.reveal("map", { layer: item.id });
  });
  row.append(open);
  return row;
}

function claimRow(
  item: SpatialClaimEvidence,
  context: Parameters<PanelDefinition["mount"]>[1],
): HTMLElement {
  const row = element("div", "wb-claim");
  row.dataset["claimId"] = item.id;
  row.append(
    item.verdict === "supported"
      ? chip("SUPPORTED", "good")
      : item.verdict === "unsupported"
        ? chip("UNSUPPORTED", "bad")
        : chip("NOT CHECKED", "warn"),
  );
  const description = element("span", "wb-claim-text", item.title);
  description.append(
    element(
      "span",
      "wb-note",
      item.layerIDs.length > 0
        ? t("smartgis.claimLinks", { layers: item.layerIDs.length, calls: item.supportingCallIDs?.length ?? 0 })
        : t("smartgis.noLinks"),
    ),
  );
  row.append(description);
  const inspect = element("button", "wb-link", t("panel.reasoning"));
  inspect.setAttribute("type", "button");
  inspect.addEventListener("click", () => {
    context.bus.publish({ kind: "claim", claimID: item.id }, context.instanceID);
    context.reveal("reasoning", { tab: "audit" });
  });
  row.append(inspect);
  return row;
}

function readFilter(raw: unknown): SpatialEvidenceFilter {
  return raw === "layers" || raw === "claims" || raw === "attention" ? raw : "all";
}
