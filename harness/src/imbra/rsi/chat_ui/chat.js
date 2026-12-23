"use strict";

const byId = id => document.getElementById(id);
const input = byId("message");
const goalMode = byId("goal-mode");
const goalLimit = byId("goal-limit");
const defaultNote = byId("check-note").textContent;
const goalStates = {
  complete: "Complete", refuted: "Refuted", blocked: "Blocked",
  paused: "Paused", stopped: "Stopped", stale: "Out of date"
};
const scroller = byId("scroll");
const sidebar = byId("sidebar");
const scienceMenu = byId("science-menu");
const scienceFilter = byId("science-filter");
const drawer = byId("drawer");
const narrow = matchMedia("(max-width: 760px)");
const statusLabels = {
  skip: "Not applicable", passed: "Passed", failed: "Failed", unchecked: "Not checked", unavailable: "Unavailable",
  unsupported: "Unsupported", stale: "Out of date", pending: "Checking"
};
const verdicts = {
  verified: "Verified", partial: "Partially checked", failed: "Check failed",
  stale: "Out of date", unchecked: "Unverified", pending: "Rechecking"
};
const checks = [
  ["scicert", "SciCert"], ["lean", "Lean"], ["validation", "Validation"],
  ["reproduced", "Reproduced"], ["sourced", "Sourced"], ["consistent", "Consistent"]
];
let session = "";
let thread = null;
let busy = false;
let threads = [];
let writer = "";
let chatModel = "";
const drafts = new Map();

function el(tag, classes = "", content) {
  const node = document.createElement(tag);
  if (classes) node.className = classes;
  if (content != null) node.textContent = String(content);
  return node;
}

function icon(id) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", "#" + id);
  svg.setAttribute("aria-hidden", "true");
  svg.append(use);
  return svg;
}

function button(classes, label, symbol, action) {
  const node = el("button", classes);
  node.type = "button";
  if (symbol) node.append(icon(symbol));
  node.append(el("span", "", label));
  node.addEventListener("click", action);
  return node;
}

function saveDraft() {
  drafts.set(thread?.id || "", {text:input.value, mode:goalMode.value, limit:goalLimit.value});
}

function setMode(mode, limit = goalLimit.value) {
  const goal = mode !== "chat";
  goalMode.value = mode;
  goalLimit.value = limit;
  goalLimit.hidden = !goal;
  input.placeholder = mode === "prove" ? "Enter a statement to prove…" :
    goal ? "What should Imbra verify?" : "Ask Imbra a question…";
  const action = mode === "prove" ? "Start proof goal" : goal ? "Start verification goal" : "Send message";
  byId("send").setAttribute("aria-label", action);
  byId("send").title = action;
  byId("model").textContent = goal ? (writer || "No writer") : chatModel;
  const hint = limit === "until" ? "Keep this page open. Three identical rejected drafts pause the search." :
    "Imbra checks each draft and sends feedback to the model.";
  byId("check-note").textContent = !goal ? defaultNote : writer ?
    writer + (mode === "prove" ? " writes the Lean proof. " : " drafts the answer or certificate. ") + hint :
    "Choose a local model to write goal drafts.";
}

function draft(text, mode = goalMode.value) {
  setMode(mode);
  input.value = text;
  input.dispatchEvent(new Event("input"));
  input.focus();
}

function example(symbol, label, text, mode) {
  const item = button("example", label, symbol, () => draft(text, mode));
  item.append(icon("arrow"));
  return item;
}

function starter(label, text) {
  const item = button("starter", label, null, () => {
    scienceMenu.close();
    draft(text);
  });
  item.firstChild.append(el("span", "prompt", text));
  item.append(icon("arrow"));
  return item;
}

function filterChecks() {
  const query = scienceFilter.value.trim().toLowerCase();
  let visible = 0;
  for (const id of ["science-studies", "science-prompts"]) {
    const list = byId(id);
    let count = 0;
    for (const item of list.children) {
      item.hidden = !item.textContent.toLowerCase().includes(query);
      if (!item.hidden) count++;
    }
    list.parentElement.hidden = !count;
    visible += count;
  }
  byId("science-empty").hidden = visible > 0;
  scienceMenu.querySelector(".science-list").scrollTop = 0;
}

function openChecks() {
  scienceFilter.value = "";
  byId("science-hint").textContent = input.value.trim()
    ? "Selecting an example replaces your draft. You can edit it before sending."
    : "Choose a starting point, then edit it or send it as written.";
  filterChecks();
  scienceMenu.showModal();
}

function examples(hasRun, science = [], studies = []) {
  const prompts = byId("science-prompts");
  const catalog = byId("science-studies");
  prompts.replaceChildren(...science.map(({label, text}) => starter(label, text)));
  catalog.replaceChildren(...studies.map(({title, id}) => starter(title, "Check the study " + id)));
  const showScience = Boolean(prompts.childElementCount || catalog.childElementCount);
  byId("science-toggle").hidden = !showScience;
  const options = byId("examples");
  options.replaceChildren(example("math", "What is 19 + 23?", "What is 19 + 23?"));
  options.append(example("goal", "Prove a polynomial identity", "(x + y)^2 = x^2 + 2*x*y + y^2", "prove"));
  if (showScience) {
    const choose = button("example", "Browse science examples", "atom", openChecks);
    choose.setAttribute("aria-haspopup", "dialog");
    choose.append(icon("arrow"));
    options.append(choose);
  } else {
    options.append(example("search", "Check 12 × 8 = 95", "Check 12 × 8 = 95"));
  }
  if (hasRun) {
    options.append(example("flask", "How did our latest RSI experiment do?", "How did our latest RSI experiment do?"));
  } else {
    const link = el("a", "example");
    link.href = "/#research";
    link.append(icon("flask"), el("span", "", "Finish an experiment in Research"), icon("arrow"));
    options.append(link);
  }
}

function clock(utc) {
  const node = el("time");
  const date = new Date(utc);
  if (!isNaN(date.getTime())) {
    node.dateTime = date.toISOString();
    node.title = date.toLocaleString();
    node.textContent = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  return node;
}

function known(map, key, fallback) {
  return Object.hasOwn(map, key) ? key : fallback;
}

function badge(name, status, verbose = false) {
  const value = known(statusLabels, status, "unchecked");
  const node = el("span", "badge " + value);
  const symbol = value === "passed" ? "check" : value === "failed" ? "close" :
    value === "stale" || value === "unavailable" ? "alert" : "dash";
  const label = statusLabels[value];
  node.append(icon(symbol), el("span", "", name));
  if (verbose || value !== "passed") node.append(el("span", "outcome", label));
  node.title = name + " · " + label;
  node.setAttribute("aria-label", node.title);
  return node;
}

function codePanel(label, value) {
  const panel = el("details", "code-panel");
  const summary = el("summary");
  summary.append(icon("caret"), el("span", "", label));
  const pre = el("pre", "", typeof value === "string" ? value : JSON.stringify(value, null, 2));
  pre.tabIndex = 0;
  panel.append(summary, pre);
  return panel;
}

function checkStrip(source, suppress, proofOnly, expanded) {
  const strip = el("span", "strip");
  for (const [key, name] of checks) {
    if (!Object.hasOwn(source || {}, key)) continue;
    const value = source?.[key];
    if (proofOnly && key === "validation" && value === "unchecked") continue;
    strip.append(badge(name, suppress || value, expanded));
  }
  return strip;
}

function coverageRow(counts) {
  const row = el("span", "claim-coverage");
  row.append(el("span", "", counts.verified + " of " + counts.total +
    (counts.total === 1 ? " claim verified" : " claims verified")));
  if (counts.failed) row.append(el("span", "missed", counts.failed + " failed"));
  if (counts.unresolved) row.append(el("span", "unresolved", counts.unresolved + " unresolved"));
  return row;
}

function claimList(body, claims, proofOnly, standalone) {
  const items = claims.map((claim, index) => proof(claim, proofOnly, standalone, index + 1));
  const verified = items.filter(item => item.dataset.state === "verified");
  if (verified.length && verified.length < items.length) {
    const filter = el("label", "claim-filter");
    const toggle = el("input");
    toggle.type = "checkbox";
    toggle.addEventListener("change", () => {
      for (const item of verified) item.hidden = toggle.checked;
    });
    filter.append(toggle, el("span", "", "Show only claims that need review"));
    body.append(filter);
  }
  body.append(...items);
}

function proof(claim, proofOnly, standalone, position) {
  const part = el("section", "claim");
  const axes = claim.checks || claim;
  if (!standalone) {
    const top = el("div", "claim-header");
    top.append(el("span", "", "Claim " + position));
    if (claim.verdict) {
      part.dataset.state = known(verdicts, claim.verdict, "unchecked");
      top.append(el("strong", "verdict", verdicts[part.dataset.state]));
    }
    part.append(top);
    part.append(el("h3", "", claim.expression));
    part.append(checkStrip(axes, null, !claim.checks && proofOnly, true));
    if (claim.detail) part.append(el("p", "context", claim.detail));
  }
  if (claim.facts?.length) {
    const facts = el("dl", "facts");
    for (const fact of claim.facts) facts.append(el("dt", "", fact.label), el("dd", "", fact.value));
    part.append(facts);
  }
  if (claim.assumptions?.length) {
    const section = el("div", "assumptions");
    const list = el("ul");
    for (const assumption of claim.assumptions) list.append(el("li", "", assumption));
    section.append(el("strong", "", "Assumptions and limits"), list);
    part.append(section);
  }
  if (claim.sources?.length) {
    const sources = el("section", "sources");
    sources.append(el("h4", "", "Source evidence"));
    for (const source of claim.sources) {
      const citation = el("div", "citation");
      citation.append(el("strong", "", source.label));
      if (source.locator) citation.append(el("p", "", source.locator));
      if (source.sha256) citation.append(el("code", "", "SHA-256  " + source.sha256));
      sources.append(citation);
    }
    part.append(sources);
  }
  if (claim.program && axes.scicert) part.append(codePanel("SciCert program", claim.program));
  if (claim.receipt && Object.keys(claim.receipt).length) {
    part.append(codePanel(axes.scicert ? "SciCert receipt" : "Verification receipt", claim.receipt));
  }
  if (claim.proof) part.append(codePanel(axes.lean === "passed" ? "Lean proof" : "Lean proof candidate", claim.proof));
  if (claim.run_digest) part.append(codePanel("Experiment digest", claim.run_digest));
  return part;
}

function repeatedDrafts(goal) {
  const last = goal.attempts.slice(-3);
  const draft = last[0]?.candidate?.trim();
  return last.length === 3 && draft && last.every(a => a.verdict !== "verified" && a.candidate?.trim() === draft);
}

function goalRecord(goal, suppress) {
  const panel = el("details", "goal");
  const state = known(goalStates, goal.state, "blocked");
  const name = goal.mode === "prove" ? "Proof goal" : "Verification goal";
  const summary = el("summary");
  panel.dataset.state = suppress || state;
  const status = suppress === "pending" ? "Rechecking" : goalStates[panel.dataset.state];
  summary.append(icon("goal"), el("strong", "", name), el("span", "goal-state", status));
  const count = goal.attempts.length;
  const inspect = el("span", "inspect", suppress ? "Goal details" :
    count + (count === 1 ? " attempt" : " attempts") + " · Drafts and feedback");
  inspect.append(icon("caret"));
  summary.append(inspect);
  if (!suppress) {
    const reason = state === "paused" && repeatedDrafts(goal) ?
      "The model repeated the same rejected draft three times. Automatic attempts have paused." : goal.reason;
    summary.append(el("span", "goal-reason", reason));
  }
  panel.append(summary);
  const body = el("div", "goal-body");
  body.append(el("strong", "", "Original target"), el("p", "goal-target", goal.target));
  if (suppress || state === "stale") {
    body.append(el("p", "context", "Attempt details are unavailable until the evidence is confirmed."));
  } else {
    const list = el("ol", "attempts");
    for (const attempt of goal.attempts) {
      const item = el("li", "goal-attempt");
      item.dataset.state = known(verdicts, attempt.verdict, "unchecked");
      const title = el("div", "attempt-title");
      title.append(el("strong", "", attempt.strategy), el("span", "verdict", verdicts[item.dataset.state]));
      item.append(title);
      if (attempt.candidate) {
        item.append(el("p", "candidate-name", "Draft by " + attempt.model),
          el("pre", "candidate", attempt.candidate));
      }
      if (attempt.feedback) item.append(el("p", "candidate-name", "Verifier feedback"), el("p", "feedback", attempt.feedback));
      const strip = checkStrip(attempt.checks, null, false, false);
      if (strip.childElementCount) item.append(strip);
      if (attempt.provider_digest) item.append(codePanel("Model receipt digest", attempt.provider_digest));
      list.append(item);
    }
    body.append(list);
  }
  panel.append(body);
  return panel;
}

async function downloadArtifact(turn, format) {
  if (busy || !session) return;
  hideError();
  lock(true);
  try {
    const response = await fetch("/__imbra/chat", {
      cache:"no-store", credentials:"omit", redirect:"error", method:"POST",
      headers:{"X-Imbra-Client":"verified", "Content-Type":"application/json", "X-Imbra-Session":session},
      body:JSON.stringify({op:"artifact", id:thread.id, head:thread.head, turn:turn.id, format})
    });
    const data = await response.json();
    const proof = format === "primary";
    if (!response.ok || data.error || !data.base64 || !data.filename?.endsWith(proof ? ".lean" : ".zip")) {
      throw Error(data.message || "The verified files are no longer available.");
    }
    const bytes = Uint8Array.from(atob(data.base64), c => c.charCodeAt(0));
    const file = new Blob([bytes], {type:proof ? "text/plain;charset=utf-8" : "application/zip"});
    const link = el("a");
    link.href = URL.createObjectURL(file);
    link.download = data.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    byId("outcome").textContent = "Download requested for " + data.filename;
  } catch (error) {
    const box = [...byId("turns").children].find(item => item.dataset.turn === turn.id);
    box?.replaceWith(exchange(turn, "stale"));
    byId("coverage").textContent = "Refresh to confirm the evidence";
    const warning = byId("error");
    warning.replaceChildren(el("span", "", error.message || "Could not download the verified files."),
      button("reload", "Refresh", "again", () => request({op:"open", id:thread.id})));
    warning.hidden = false;
  } finally {
    lock(false);
  }
}

function downloads(turn) {
  const panel = el("section", "artifacts");
  panel.setAttribute("aria-label", "Verified files");
  const actions = el("div", "download-actions");
  if (turn.artifact.primary === "Proof.lean") {
    actions.append(button("download-proof", "Download proof", "download", () => downloadArtifact(turn, "primary")));
  }
  actions.append(button("download-certificate", "Download certificate", "download", () => downloadArtifact(turn, "zip")));
  const info = el("details", "artifact-info");
  const summary = el("summary");
  summary.append(icon("caret"), el("span", "", "ZIP contents and certificate digest"));
  const hash = el("code", "certificate-hash", turn.artifact.digest);
  const files = el("ul");
  for (const path of turn.artifact.files) files.append(el("li", "", path));
  info.append(summary, el("p", "", "SHA-256 of Certificate.json"), hash, files);
  panel.append(actions, info);
  return panel;
}

function exchange(turn, override) {
  const box = el("article", "exchange");
  box.dataset.turn = turn.id;
  const question = el("div", "question", turn.question);
  question.setAttribute("aria-label", "Your message");
  const answer = el("div", "answer");
  const author = el("div", "author");
  author.append(icon("layers"), el("strong", "", "Imbra"), clock(turn.created));
  if (turn.model) {
    const count = turn.claims?.[0]?.receipt?.score_replays;
    const authorModel = !override && turn.verdict !== "stale" && turn.goal?.attempts.at(-1)?.model;
    const origin = authorModel ? "Draft by " + authorModel :
      count && turn.run_digest && !turn.provider_digest ? "Run " + turn.run_digest.slice(0, 10) + " · " + count + " scores" : turn.model;
    author.append(el("span", "origin", origin));
  }
  const verdict = override || known(verdicts, turn.verdict, "unchecked");
  const suppress = verdict === "stale" || verdict === "pending" ? verdict : null;
  const details = el("details", "evidence");
  details.dataset.state = verdict;
  const summary = el("summary");
  const label = el("strong", "verdict", verdicts[verdict]);
  const proofOnly = turn.kind === "arithmetic" || (turn.kind === "model" &&
    turn.claims?.length > 0 && turn.claims.every(c => !c.checks));
  const strip = checkStrip(turn.checks, suppress, proofOnly, false);
  const inspect = el("span", "inspect", "Evidence");
  inspect.append(icon("caret"));
  summary.append(label);
  if (!suppress && turn.coverage?.total > 0) summary.append(coverageRow(turn.coverage));
  if (strip.childElementCount) summary.append(strip);
  summary.append(inspect);
  const body = el("div", "evidence-body");
  if (turn.checked && Number.isInteger(turn.revision)) {
    const record = el("p", "record", "Revision " + turn.revision + " · ");
    const checked = clock(turn.checked);
    checked.textContent = checked.title;
    record.append(turn.revision > 1 && !turn.goal_step ? "Rechecked " : "Checked ", checked);
    body.append(record);
  }
  const standalone = turn.kind === "study" || turn.kind === "arithmetic";
  if (turn.detail && (verdict !== "failed" || !standalone || turn.kind === "study")) body.append(el("p", "context", turn.detail));
  if (!suppress) claimList(body, turn.claims || [], proofOnly, standalone);
  if (turn.catalog_digest) body.append(codePanel("Study catalog digest", turn.catalog_digest));
  if (turn.run_digest && !turn.claims?.some(c => c.run_digest === turn.run_digest)) {
    body.append(codePanel("Original experiment digest", turn.run_digest));
  }
  if (turn.replica_digest) body.append(codePanel("Reproduction digest", turn.replica_digest));
  if (turn.provider_digest) body.append(codePanel("Model receipt digest", turn.provider_digest));
  if (!suppress && turn.prior_checks?.length) {
    body.append(codePanel("Previous checks · historical only", turn.prior_checks.map(item =>
      "Revision " + item.revision + " · " + new Date(item.checked).toLocaleString() + " · " + item.verdict +
      "\n" + checks.filter(([key]) => item.checks[key]).map(([key, name]) =>
        name + " " + item.checks[key]).join(" · ") +
      "\n" + item.digest).join("\n\n")));
  }
  if (turn.digest) body.append(codePanel("Turn digest", turn.digest));
  if (verdict === "pending") body.replaceChildren(el("p", "context", "Rechecking the recorded evidence…"));
  details.append(summary, body);
  const recheck = button("recheck", "Recheck", "again", () => {
    if (!busy) request({op:"recheck", id:thread.id, turn:turn.id, head:thread.head});
  });
  const useDraft = button("edit", "Edit as new", "edit", () => {
    if (busy) return;
    const text = turn.goal?.target || turn.question;
    if (input.value.trim() && input.value !== text) {
      input.focus();
      byId("error").replaceChildren(el("span", "", "Send or clear your draft before editing a previous question."));
      byId("error").hidden = false;
      return;
    }
    draft(text, turn.goal?.mode);
  });
  answer.append(author);
  if (verdict === "stale") {
    answer.append(el("p", "reason", "Archived reply. Its evidence is out of date."));
  }
  if (turn.study_title) answer.append(el("h3","study-name",turn.study_title));
  if (!suppress && turn.context) answer.append(el("p", "run-context", turn.context));
  answer.append(el("div", "reply", turn.text));
  if (verdict === "failed") {
    const index = turn.claims?.findIndex(c => c.verdict === "failed" ||
      checks.some(([key]) => (c.checks || c)[key] === "failed"));
    const failed = turn.claims?.[index];
    let message = failed?.detail || turn.detail || "This claim failed a check.";
    if ((turn.kind === "study" || turn.grounding) && turn.checks.lean === "passed" &&
        (!Object.hasOwn(turn.checks, "scicert") || turn.checks.scicert === "passed")) {
      const mismatch = turn.checks.consistent === "failed";
      const blocked = turn.checks.validation === "failed";
      if (mismatch || blocked) {
        message = "The score checks passed." +
          (mismatch ? " The claim differs from the recorded results." : "") +
          (blocked ? " The run missed a validation threshold." : "");
      }
    } else if (failed && turn.claims.length > 1) {
      const names = checks.filter(([key]) => (failed.checks || failed)[key] === "failed").map(([, name]) => name);
      if (names.length) message = "Claim " + (index + 1) + " failed " + names.join(", ") + ". Open Evidence for details.";
    }
    const reason = el("p", "reason", message);
    reason.prepend(icon("alert"));
    answer.append(reason);
  } else if (verdict === "partial" && turn.kind === "model") {
    answer.append(el("p", "scope", "Only the listed claims were checked. The rest of this reply remains unverified."));
  } else if (verdict === "unchecked" && turn.kind === "model" && !turn.claims?.length) {
    answer.append(el("p", "scope", "No supported claim was detected in this reply."));
  }
  if (!suppress && turn.correction) {
    const correction = el("div", "correction");
    const title = turn.grounding ? "Recorded experiment" : "Independent calculation";
    correction.append(el("strong", "", title), el("p", "", turn.correction));
    answer.append(correction);
  }
  if (turn.goal) answer.append(goalRecord(turn.goal, suppress));
  if (turn.artifact && verdict === "verified" && turn.goal?.state === "complete") answer.append(downloads(turn));
  const controls = el("div", "reply-actions");
  const canResume = turn.goal && ["paused", "stopped"].includes(turn.goal.state);
  const canPursue = !turn.goal && turn.kind === "model" && ["failed", "partial"].includes(verdict);
  if (!suppress && (canResume || canPursue)) {
    const pursueWith = limit => {
      if (busy) return;
      request({op:"pursue", id:thread.id, turn:turn.id, head:thread.head, limit,
        mode:turn.goal?.mode || (goalMode.value === "prove" ? "prove" : "verify")});
    };
    const pursue = button("pursue", canResume ? "Resume goal" : "Pursue goal", "goal",
      () => pursueWith(goalLimit.value));
    pursue.title = canResume ? "Continue with the original target and earlier attempts" :
      "Try to verify the original question, keeping this reply in the conversation";
    controls.append(pursue);
    if (canResume) controls.append(button("pursue-until", "Until resolved", null, () => pursueWith("until")));
  }
  controls.append(recheck);
  answer.append(details, controls);
  box.append(question, useDraft, answer);
  return box;
}

function list() {
  const history = byId("threads");
  history.replaceChildren();
  if (!threads.length) history.append(el("p", "quiet", "Your chats will appear here."));
  for (const item of threads) {
    const entry = button("thread", item.title, "bubble", () => {
      if (!busy) request({op:"open", id:item.id});
    });
    if (item.id === thread?.id) entry.setAttribute("aria-current", "page");
    entry.title = item.title;
    if (Number.isInteger(item.verified) && item.turns > 0) {
      const count = el("small", "", item.verified + "/" + item.turns);
      count.title = item.verified + " of " + item.turns + " replies verified";
      count.setAttribute("aria-label", count.title);
      entry.append(count);
    }
    history.append(entry);
  }
}

function display(active, recheck) {
  thread = active;
  const turns = active?.turns || [];
  const panel = byId("turns");
  panel.replaceChildren(...turns.map(turn => exchange(turn)));
  const count = turns.filter(turn => turn.verdict === "verified").length;
  const coverage = byId("coverage");
  coverage.textContent = turns.length ? count + " of " + turns.length +
    (turns.length === 1 ? " reply verified" : " replies verified") : "";
  coverage.title = active?.title || "";
  byId("welcome").hidden = Boolean(turns.length);
  document.title = (active?.title || "Verified chat") + " · Imbra";
  list();
  const saved = drafts.get(thread?.id || "");
  input.value = saved?.text || "";
  setMode(saved?.mode || "chat", saved?.limit || "4");
  resize();
  if (drawer.open) drawer.close();
  if (recheck) {
    const box = [...panel.children].find(item => item.dataset.turn === recheck);
    if (box) {
      box.querySelector(".evidence").open = true;
      box.scrollIntoView({block:"nearest"});
      box.querySelector(".recheck").focus({preventScroll:true});
    }
  } else {
    scroller.scrollTop = turns.length ? scroller.scrollHeight : 0;
  }
}

function resize() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 142) + "px";
  byId("send").disabled = busy || !session || !input.value.trim();
}

function lock(state) {
  busy = state;
  input.readOnly = state || !session;
  for (const item of document.querySelectorAll(".thread,.recheck,.edit,.reply-actions button,.download-actions button,.starter,button.example,#new-chat,#science-toggle,#goal-mode,#goal-limit")) {
    item.disabled = state || !session;
  }
  byId("composer").setAttribute("aria-busy", String(state));
  resize();
}

function hideError() {
  byId("error").hidden = true;
  byId("error").replaceChildren();
}

function monitorGoal(token, progress, continuous) {
  const bar = byId("goal-progress");
  const label = byId("goal-status");
  const stop = byId("goal-stop");
  let finished = false;
  let stopping = false;
  let halted = false;
  let timer;

  async function control(op, keepalive = false) {
    const response = await fetch("/__imbra/chat", {
      cache:"no-store", credentials:"omit", redirect:"error", method:"POST", keepalive,
      headers:{"X-Imbra-Client":"verified", "Content-Type":"application/json", "X-Imbra-Session":session},
      body:JSON.stringify({op, token})
    });
    if (!response.ok) throw Error("Goal controls are unavailable.");
    return response.json();
  }

  async function poll() {
    try {
      const status = await control("goal_status");
      if (finished || stopping) return;
      if (status.active) {
        progress.hidden = true;
        bar.hidden = false;
        const count = continuous ? " · Until resolved" : " of " + status.limit;
        const message = status.attempt ? "Attempt " + status.attempt + count + " · " + status.message : status.message;
        if (label.textContent !== message) label.textContent = message;
        stop.disabled = status.stopping;
      }
    } catch {
      // Losing progress must never resend the request that started the goal.
      if (!finished && !bar.hidden && !stopping) label.textContent = "Waiting for an update…";
    }
    if (!finished && !stopping) timer = setTimeout(poll, 1000);
  }

  async function stopGoal() {
    if (finished || stopping) return;
    halted = true;
    stopping = true;
    stop.disabled = true;
    label.textContent = "Stopping after the current attempt…";
    try {
      await control("goal_stop");
    } catch {
      if (finished) return;
      stopping = false;
      stop.disabled = false;
      label.textContent = "Could not confirm the stop. Try again.";
      clearTimeout(timer);
      timer = setTimeout(poll, 2500);
    }
  }

  function leaving() {
    halted = true;
    stopping = true;
    if (continuous) control("goal_stop", true).catch(() => {});
  }

  if (continuous) {
    progress.hidden = true;
    bar.hidden = false;
    stop.disabled = false;
    label.textContent = "Until resolved · Preparing the goal…";
  }
  window.addEventListener("pagehide", leaving);
  stop.addEventListener("click", stopGoal);
  timer = setTimeout(poll, 150);
  function finish() {
    finished = true;
    clearTimeout(timer);
    window.removeEventListener("pagehide", leaving);
    stop.removeEventListener("click", stopGoal);
    bar.hidden = true;
    label.textContent = "";
  }
  return {
    get halted() { return halted; },
    finish,
    next(attempt) {
      if (!halted) label.textContent = "Until resolved · Preparing attempt " + attempt;
    }
  };
}

function untilMode(text) {
  const match = text.match(/^(?:please )?keep (?:trying|working|going|looping) until (?:you (?:can )?)?(prove|verify)(?: that)?\s+.+$/is);
  if (match) return match[1].toLowerCase() === "prove" ? "prove" : "verify";
  const follow = thread?.turns.length && text.match(/^(?:please )?keep (?:working|going|trying|looping) until (?:it(?:'s| is)|this is|you (?:can )?get it) (verified|proven|proved)[.!]?$/i);
  if (follow) return follow[1].toLowerCase() === "verified" ? "verify" : "prove";
}

async function fetchChat(payload) {
  const headers = {"X-Imbra-Client":"verified"};
  const config = {cache:"no-store", credentials:"omit", redirect:"error", headers};
  if (payload) {
    headers["Content-Type"] = "application/json";
    headers["X-Imbra-Progress"] = "1";
    headers["X-Imbra-Session"] = session;
    config.method = "POST";
    config.body = JSON.stringify(payload);
  }
  const response = await fetch("/__imbra/chat", config);
  const data = await response.json();
  if (!response.ok || data?.error) throw Error(data?.message || "Could not complete this request.");
  if (!data.session || !Array.isArray(data.threads)) throw Error("Unexpected conversation data.");
  return data;
}

async function runUntilResolved(payload, monitor, pending) {
  // One checked attempt per request keeps Stop and the no-progress guard
  // effective even for a fast writer. Never resubmit an uncertain attempt.
  let current = {...payload, limit:1};
  let goalId;
  let attempts = 0;
  const latest = el("div", "goal-latest");
  pending.append(latest);
  while (true) {
    const data = await fetchChat(current);
    const active = data.thread;
    const turn = active?.turns.find(t => t.digest === active.head);
    const goal = turn?.goal;
    if (!goal || goal.state !== "paused" || turn.verdict === "stale" || monitor.halted) return data;
    if (data.session !== session || (current.id && current.id !== active.id) || current.head === active.head ||
        (goalId && goalId !== turn.id) || goal.mode !== current.mode || goal.attempts.length <= attempts) {
      throw Error("The conversation changed. Reopen the goal to check its progress.");
    }
    goalId = turn.id;
    attempts = goal.attempts.length;
    const prev = goal.attempts.at(-1);
    if (!prev.candidate || repeatedDrafts(goal)) return data;
    latest.replaceChildren(el("strong", "", "Draft " + attempts + " by " + prev.model),
      el("pre", "candidate", prev.candidate), el("strong", "", "Verifier feedback"), el("p", "feedback", prev.feedback));
    scroller.scrollTop = scroller.scrollHeight;
    monitor.next(attempts + 1);
    await new Promise(resolve => setTimeout(resolve, 400));
    if (monitor.halted) return data;
    current = {op:"pursue", id:active.id, turn:goalId, head:active.head, limit:1, mode:goal.mode, token:payload.token};
  }
}

async function request(payload) {
  if (busy) return;
  hideError();
  byId("outcome").textContent = "";
  lock(true);
  const pending = byId("pending");
  const op = payload?.op;
  const sending = op === "send" || op === "goal";
  const track = sending || op === "pursue";
  if (op === "open" || !op) {
    byId("turns").replaceChildren();
    byId("welcome").hidden = true;
    byId("coverage").textContent = "";
    if (drawer.open) drawer.close();
  }
  if (!sending) {
    for (const count of document.querySelectorAll(".thread small")) count.remove();
  }
  if (sending) {
    saveDraft();
    byId("welcome").hidden = true;
    pending.append(el("div", "question", payload.text));
    input.value = "";
    resize();
  }
  if (op === "recheck") {
    const current = thread.turns.find(turn => turn.id === payload.turn);
    const box = [...byId("turns").children].find(n => n.dataset.turn === payload.turn);
    box.replaceWith(exchange(current, "pending"));
    byId("coverage").textContent = "Rechecking evidence…";
    lock(true);
  }
  const progress = el("div", "progress");
  let message = "Loading chat…";
  if (op === "recheck") message = "Rechecking the recorded evidence…";
  if (op === "goal" || op === "pursue") message = "Preparing the goal…";
  if (op === "send") {
    message = /^(?:\/reproduce|Repeat my RSI experiment from scratch and compare the results)[.!]?$/i.test(payload.text)
      ? "Collecting data, training and comparing checkpoints. This can take several minutes…"
      : "Preparing the reply and checking claims…";
  }
  progress.append(el("span", "spinner"), el("span", "", message));
  pending.append(progress);
  pending.hidden = false;
  if (op !== "recheck") scroller.scrollTop = scroller.scrollHeight;
  let monitor;
  try {
    const continuous = track && payload.limit === "until";
    if (track) {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      payload.token = Array.from(bytes, n => n.toString(16).padStart(2, "0")).join("");
      monitor = monitorGoal(payload.token, progress, continuous);
      if (op !== "send" && !continuous) payload.limit = Number(payload.limit);
    }
    const data = continuous ? await runUntilResolved(payload, monitor, pending) : await fetchChat(payload);
    session = data.session;
    threads = data.threads;
    if (sending) drafts.delete(payload.id);
    chatModel = data.model || "Local";
    writer = data.writer || "";
    examples(data.has_run, data.science, data.studies);
    pending.hidden = true;
    display(data.thread, op === "recheck" ? payload.turn : null);
    if (track || op === "recheck") {
      const turn = thread.turns.find(t => t.digest === thread.head) || thread.turns.at(-1);
      const state = verdicts[known(verdicts, turn.verdict, "unchecked")];
      if (track && turn.goal) {
        const box = [...byId("turns").children].find(n => n.dataset.turn === turn.id);
        box?.querySelector(".goal").scrollIntoView({block:"nearest"});
      }
      byId("outcome").textContent = state + ". " + (turn.goal?.reason || (turn.verdict === "failed" && turn.correction
        ? "Independent calculation " + turn.correction
        : "Open Evidence to inspect the checks."));
    }
    if (sending && !narrow.matches) input.focus();
  } catch (error) {
    threads = threads.map(item => ({...item, verified:null}));
    if (thread && (op === "recheck" || track)) {
      const turns = thread.turns.map(turn => ({
        id:turn.id, question:turn.question, text:turn.text, model:turn.model, created:turn.created,
        verdict:"stale", detail:"Reopen this chat to refresh its evidence."
      }));
      display({...thread, turns}, payload.turn);
      byId("coverage").textContent = "Checks out of date";
    } else {
      display(null);
    }
    const warning = byId("error");
    warning.replaceChildren(el("span", "", error.message || "Could not open this chat."),
      button("reload", "Refresh", "again", () => request()));
    warning.hidden = false;
  } finally {
    monitor?.finish();
    pending.replaceChildren();
    pending.hidden = true;
    lock(false);
  }
}

// The unified workbench owns task consent, research navigation and model selection.
const workbench = window.parent !== window && typeof window.parent.imbraTask === "function" ? window.parent : null;
if (workbench) {
  document.querySelector('header a[href="/#research"]').hidden = true;
  document.addEventListener("click", event => {
    if (event.target.closest?.('a[href="/#research"]')) {
      event.preventDefault();
      workbench.document.getElementById("tab-research").click();
    }
  });
  window.imbraModel = name => {
    writer = chatModel = name;
    setMode(goalMode.value);
  };
}

byId("composer").addEventListener("submit", event => {
  event.preventDefault();
  if (!busy && goalMode.value === "chat" && workbench?.imbraTask(input)) return;
  const mode = goalMode.value === "chat" ? untilMode(input.value.trim()) : goalMode.value;
  const action = mode ? {op:"goal", mode, limit:goalMode.value === "chat" ? "until" : goalLimit.value} : {op:"send"};
  if (!busy && session && input.value.trim()) request({
    ...action, id:thread?.id || "", head:thread?.head || "", text:input.value.trim()
  });
});
goalMode.addEventListener("change", () => {
  setMode(goalMode.value);
  saveDraft();
});
goalLimit.addEventListener("change", () => {
  setMode(goalMode.value);
  saveDraft();
});
input.addEventListener("input", () => {
  hideError();
  saveDraft();
  resize();
});
input.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    byId("composer").requestSubmit();
  }
});
byId("new-chat").addEventListener("click", () => {
  hideError();
  display(null);
  input.focus();
});
byId("explain").addEventListener("click", () => byId("guide").showModal());
byId("science-toggle").addEventListener("click", openChecks);
byId("science-close").addEventListener("click", () => scienceMenu.close());
byId("science-guide").addEventListener("click", () => byId("guide").showModal());
scienceFilter.addEventListener("input", filterChecks);
scienceFilter.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.isComposing) {
    event.preventDefault();
    scienceMenu.querySelector(".starter:not([hidden])")?.click();
  }
});
byId("open-nav").addEventListener("click", () => {
  drawer.append(sidebar);
  drawer.showModal();
});
byId("close-nav").addEventListener("click", () => drawer.close());
drawer.addEventListener("close", () => drawer.before(sidebar));
drawer.addEventListener("click", e => { if (e.target === drawer) drawer.close(); });
narrow.addEventListener("change", () => { if (drawer.open) drawer.close(); });
window.addEventListener("resize", resize);
window.addEventListener("pageshow", event => {
  if (event.persisted) request(thread && {op:"open", id:thread.id});
});
request();
