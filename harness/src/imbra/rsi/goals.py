"""Pursue a fixed, host-parsed target. Only candidate answers and proof methods can change."""

from __future__ import annotations

import re
import secrets
import threading
from contextlib import contextmanager

from . import author, checkers, claims, conversation, lean_goal, natural, replication, run_claims, science
from .journal import identifier, now
from .vv import encode

_MAX = 8
_PREFIX = re.compile(
    r"(?:(?:set|start|create) (?:a )?)?(verification|proof) goal(?:\s*[:—]\s*| (?:to |for )?)(.+)", re.I | re.S
)
_UNTIL = re.compile(
    r"(?:please )?(?:keep (?:trying|working|going|looping) until (?:you (?:can )?)?|"
    r"(?:keep trying|set a goal) to )(prove|verify)(?: that)?\s+(.+)",
    re.I | re.S,
)
_RESUME = re.compile(r"(?:continue|resume) (?:(?:the|my|this) )?(?:(proof|verification) )?goal[.!]?", re.I)
_PREVIOUS = re.compile(
    r"(?:(?:please )?keep (?:working|going|trying|looping) until (?:it(?:'s| is)|this is|you (?:can )?get it) "
    r"(verified|proven|proved)|(?:prove|verify) (?:this|that|the last answer) as a goal)[.!]?",
    re.I,
)
_FORMAL = {"identity", "derivative", "arithmetic", "units", "dimensions", "mean", "variance"}
_NUMBER = re.compile(r"[-+−]?(?:[0-9]{1,40}(?:\.[0-9]{1,40})?|\.[0-9]{1,40})(?:/[1-9][0-9]{0,39})?")


def intention(question, history):
    """Only explicit user requests enter the loop. Never call this on a model proposal."""
    if history and (
        m := re.fullmatch(
            r"(?:(?:please|can you|could you) )?(?:write|construct|create|generate|build|produce|give me) (?:a |the )?"
            r"((?:lean )?proof|(?:v&v |verification(?: and validation)? |scicert )?certificate)"
            r"(?: (?:of|for) (?:it|this|that|the last answer))?[.!?]?",
            question,
            re.I,
        )
    ):
        previous = history[-1]
        mode = "prove" if m[1].lower().endswith("proof") else "verify"
        return mode, previous["question"], previous
    if m := re.fullmatch(r"(?:(?:please|can you|could you) )?prove (?:that )?(.+)", question, re.I | re.S):
        return "prove", m[1].strip(), None
    if m := re.fullmatch(
        r"(?:(?:please|can you|could you) )?(?:write|construct|create|generate|build|produce|give me) (?:a |the )?(?:lean )?proof (?:of|for|that) (.+)",
        question,
        re.I | re.S,
    ):
        return "prove", m[1].strip(), None
    if m := re.fullmatch(
        r"(?:(?:please|can you|could you) )?(?:write|construct|create|generate|build|produce|give me) (?:a |the )?(?:v&v|verification(?: and validation)?|scicert) certificate (?:of|for|that) (.+)",
        question,
        re.I | re.S,
    ):
        return "verify", m[1].strip(), None
    if m := _PREFIX.fullmatch(question) or _UNTIL.fullmatch(question):
        mode = "prove" if m[1].lower() in ("prove", "proof") else "verify"
        return mode, m[2].strip(), None
    if m := _RESUME.fullmatch(question):
        for item in reversed(history):
            goal = item.get("goal")
            if goal and goal["state"] in ("stopped", "paused"):
                if not m[1] or (m[1].lower() == "proof") == (goal["mode"] == "prove"):
                    return goal["mode"], goal["target"], item
        raise ValueError("There is no paused goal to resume in this conversation.")
    if history and (m := _PREVIOUS.fullmatch(question)):
        previous = history[-1]
        mode = "prove" if (m[1] or question).lower().startswith("prov") else "verify"
        return mode, previous["question"], previous
    return None


def options(mode, limit):
    if mode not in ("verify", "prove") or type(limit) is not int or not 1 <= limit <= _MAX:
        raise ValueError("Choose a verification or proof goal and a limit from 1 to 8 attempts.")


class Progress:
    """Independent of the conversation lock so the browser can stop a busy goal."""

    def __init__(self):
        self.lock = threading.Lock()
        self.active = None

    def control(self, body):
        if set(body) != {"op", "token"}:
            raise ValueError("Invalid goal control.")
        token = identifier(body["token"])
        with self.lock:
            if not self.active or self.active[0] != token:
                return dict(active=False)
            state = self.active[1]
            if body["op"] == "goal_stop":
                state["stopping"] = True
            return dict(state, active=True)

    @contextmanager
    def track(self, token, limit):
        with self.lock:
            self.active = (token, dict(attempt=0, limit=limit, message="Preparing the goal", stopping=False))
        try:
            yield self
        finally:
            with self.lock:
                self.active = None

    def start(self, attempt, message):
        with self.lock:
            state = self.active[1]
            state.update(attempt=attempt, message=message)
            return not state["stopping"]


def plan(chat, target, history, source, expression):
    """Freeze the exact question, sample, verifier inputs and run selection before inference."""
    prior = next((t["run_digest"] for t in reversed(history) if t.get("run_digest")), None)
    if header := lean_goal.parse(target.removesuffix("?").removesuffix(".")):
        return dict(kind="lean", statement=header)
    if target.lower().startswith("theorem "):
        return dict(
            kind="unsupported", reason="Use a single Lean theorem with Nat or Prop variables and no proof body."
        )
    query = target
    if re.fullmatch(
        r"(?:(?:my|our|the|this) )?(?:latest )?(?:rsi )?(?:experiment|study|run|results?)[.?]?", target, re.I
    ):
        query = "Verify " + target
    action = conversation.intent(query, prior)
    if action in ("repeat", "interpret"):
        return dict(
            kind="unsupported",
            reason="Choose a specific recorded result or claim. A goal cannot start training or certify an interpretation.",
        )
    if action in ("audit", "results", "count"):
        if source:
            pin = source.get("run_digest")
        else:
            _, pin = conversation.select_run(chat.supply_runs(), target, prior)
        if not pin:
            return dict(kind="unsupported", reason="Select a completed RSI run and its original receipt first.")
        return dict(kind=action, run_digest=pin, query="How many scores were checked?" if action == "count" else query)
    if key := conversation.study_id(target, chat.catalog):
        return dict(kind="catalog", key=key)
    if sample := (source or {}).get("sample") or conversation.sample(target, history):
        return dict(kind="sample", sample=sample)
    if claims.solve(expression):
        return dict(kind="calculation", expression=expression)
    converted = natural.conversion(target)
    tasks = [converted] if converted else natural.extract(target, arithmetic=True)
    if tasks is None:
        tasks = science.parse(target)
    if not tasks or len(tasks) > 16:
        return dict(
            kind="unsupported", reason="Specify a checkable equation, sample, scientific claim or recorded RSI result."
        )
    if len(tasks) == 1 and isinstance(tasks[0], dict) and tasks[0].get("kind") in ("identity", "derivative"):
        return dict(kind="algebra", claim=tasks[0])
    return dict(kind="claims", claims=tasks)


def _unresolved(message, *, axis="validation", status="unsupported"):
    report = dict(expression="Unresolved goal", detail=message, checks={axis: status})
    return science.summarize([report])


def _replay(chat, plan):
    pin = plan["run_digest"]
    folder = next((p for p, d in chat.supply_runs() if d == pin), None)
    if not folder:
        raise ValueError("The original run is no longer available.")
    return folder, pin


def _study(evidence):
    report = dict(
        evidence, expression="Held-out score agreement and original validation limits", summary=evidence["text"]
    )
    report.pop("text")
    return dict(science.summarize([report]), run_digest=evidence["run_digest"])


def _answer(plan, candidate=None, evidence=None):
    """A proposal can only fill the answer slot of this question, never supply a proposition."""
    kind = plan["kind"]
    if kind == "sample":
        return conversation.statistic(plan["sample"], candidate)
    if kind == "count":
        if candidate is None:
            return _study(evidence)
        return conversation.grounded(candidate, dict(evidence), "count")
    if candidate is None:
        expression = claims.solve(plan["expression"])
    elif _NUMBER.fullmatch(candidate.strip()):
        expression = f"{plan['expression']} = {candidate.strip()}"
    else:
        return dict(_unresolved("The proposed answer was not a single number."), text=candidate)
    result = science.collected([dict(kind="arithmetic", expression=expression)])
    result["text"] = candidate if candidate is not None else expression
    return result


_LABELS = {
    "proof": "Writing and checking a Lean proof",
    "numeric": "Writing a numerical answer",
    "certificate": "Constructing a V&V certificate",
}


def _method(goal):
    if goal["mode"] == "prove" or goal["spec"]["kind"] == "lean":
        return "proof"
    if goal["spec"]["kind"] in ("calculation", "sample"):
        return "numeric"
    return "certificate"


def _fixed(chat, goal):
    spec = goal["spec"]
    kind = spec["kind"]
    if kind == "algebra":
        return science.collected([spec["claim"]])
    if kind == "claims":
        return science.collected(spec["claims"], chat.catalog)
    if kind == "catalog":
        return science.study(chat.catalog, spec["key"])
    if kind in ("results", "count"):
        return _study(run_claims.answer(*_replay(chat, spec), spec["query"]))
    if kind == "audit":
        reports, extra = replication.inspect(*_replay(chat, spec), chat.journal.root, None, False)
        return dict(science.summarize(reports), **extra)
    if kind in ("sample", "calculation"):
        return _answer(spec)
    return _unresolved(spec["reason"])


def _proof_allowed(spec):
    if spec["kind"] in ("sample", "calculation", "algebra", "lean"):
        return True
    return (
        spec["kind"] == "claims"
        and len(spec["claims"]) == 1
        and all(isinstance(c, dict) and c.get("kind") in _FORMAL for c in spec["claims"])
    )


def _evaluate(chat, goal, method, replay, cache):
    spec = goal["spec"]
    files = {}
    if spec.get("requires_scicert"):
        try:
            available = checkers.scicert_available()
        except (ImportError, OSError, RuntimeError, ValueError):
            reason = "The installed SciCert checker could not load."
            return _unresolved(reason, axis="scicert", status="unavailable"), {}, False, files
        if not available:
            reason = "A SciCert certificate requires a separate SciCert installation."
            return _unresolved(reason, axis="scicert", status="unavailable"), {}, False, files
    if method == "proof" and not _proof_allowed(spec):
        return (
            _unresolved("Give one formal statement. Empirical evidence requires a verification goal."),
            {},
            False,
            files,
        )
    if method == "numeric":
        if replay:
            proposal = {k: replay[k] for k in ("candidate", "model", "provider_digest")}
        else:
            prompt = goal["target"] + "\nReturn only the requested number."
            if spec["kind"] == "sample":
                prompt += f"\nOriginal data: {spec['sample']['values']}"
            proposal = author.draft(chat, goal, prompt)
        result = _answer(spec, proposal["candidate"])
        files["Answer.json"] = encode({"answer": proposal["candidate"]})
        return result, proposal, True, files
    base = None
    if spec["kind"] != "lean":
        if "base" not in cache:
            cache["base"] = _fixed(chat, goal)
        base = dict(cache["base"])
        if base["verdict"] != "verified":
            return base, {}, False, files
        if spec.get("requires_scicert") and any(c["checks"].get("scicert") != "passed" for c in base["claims"]):
            return _unresolved("SciCert does not cover this target.", axis="scicert"), {}, False, files
    if spec.get("run_digest"):
        if "files" not in cache:
            from . import run_certificate

            cache["files"] = run_certificate.build(*_replay(chat, spec))
        files.update(cache["files"])
    result, proposal, more = author.write(chat, goal, base, files, replay)
    return result, proposal, more, files


def _decision(goal, result, more):
    checks = result["checks"]
    if result["verdict"] == "verified":
        if goal["spec"].get("requires_scicert") and not (
            result["claims"] and all(c["checks"].get("scicert") == "passed" for c in result["claims"])
        ):
            result["verdict"] = "partial"
            return "blocked", "A SciCert replay is required for every requested claim."
        if goal["mode"] == "prove" and not (
            result["claims"]
            and all(c.get("checks", {}).get("lean") == "passed" and c.get("proof") for c in result["claims"])
        ):
            result["verdict"] = "partial"
            return "blocked", "A Lean proof of each requested statement is required."
        return "complete", (
            "Lean checked the requested statements."
            if goal["mode"] == "prove"
            else "All applicable checks passed for this target."
        )
    if not more and result["claims"][0]["expression"] == "Model draft":
        return "blocked", result["claims"][0]["detail"]
    if goal["spec"].get("requires_scicert") and checks.get("scicert") == "unavailable":
        return "blocked", result["claims"][0]["detail"]
    if "unavailable" in checks.values():
        return "blocked", "Required evidence or a verifier is unavailable."
    if more:
        return "paused", "Another approach is available. Resume to continue with the same target."
    if goal["spec"]["kind"] in ("count", "audit", "results"):
        if checks.get("validation") == "failed":
            return "blocked", "The experiment missed a validation limit. Its original policy still applies."
        if checks.get("consistent") == "failed":
            return "refuted", "The claim conflicts with the verified experiment."
        return "blocked", "The recorded run did not meet every required check."
    for claim in result["claims"]:
        if any(f["label"] == "Counterexample" for f in claim.get("facts", [])) or (
            claim.get("checks", {}).get("lean") == "failed"
            and any(
                word in claim.get("detail", "") for word in ("negation", "confirmed the mismatch", "counterexample")
            )
        ):
            return "refuted", claim["detail"]
    if goal["spec"]["kind"] == "unsupported":
        return "blocked", goal["spec"]["reason"]
    if len(result["claims"]) == 1 and result["verdict"] == "unchecked":
        return "blocked", result["claims"][0]["detail"]
    return "blocked", "No remaining method can establish the entire target. Inspect the individual checks."


def _attempt(chat, goal, method, cache, replay=None):
    try:
        result, proposal, more, files = _evaluate(chat, goal, method, replay, cache)
    except (ValueError, RuntimeError, ImportError, OSError, ArithmeticError, RecursionError):
        result = _unresolved("Could not use the local model, verifier or original evidence. Check the selected inputs.")
        more, proposal, files = False, {}, {}
    if pin := goal["spec"].get("run_digest"):
        result["run_digest"] = pin
    state, reason = _decision(goal, result, more)
    feedback = result.get("correction") or result["claims"][0]["detail"]
    if state == "complete":
        try:
            result["artifact"] = author.publish(chat, goal, result, proposal, files)
        except (OSError, ValueError):
            state, reason = "blocked", "The artifact could not be saved and verified in the private store."
            result = _unresolved(reason)
            feedback = reason
    label = _LABELS[method]
    if proposal and goal["attempts"] and replay is None:
        label = "Revision using verifier feedback"
    if proposal and method == "numeric" and state == "paused" and not result.get("correction"):
        feedback = "The proposed number did not verify. " + feedback
    entry = dict(
        strategy=label,
        method=method,
        verdict=result["verdict"],
        feedback=feedback[:600],
        checks=result["checks"],
        checked=now(),
        **proposal,
    )
    result.update(kind="science", model=proposal.get("model", "Imbra Science"))
    if method == "numeric" and proposal and proposal["candidate"] == result["text"]:
        result.update(kind="model", provider_digest=proposal["provider_digest"])
    return result, entry, state, reason


def recheck(chat, previous):
    """Verify only the recorded final method and original inputs. No model or training."""
    goal = previous["goal"]
    if not goal["attempts"]:
        return previous
    entry = goal["attempts"][-1]
    if not entry.get("provider_digest") and goal["state"] != "refuted":
        return previous
    result, _, state, reason = _attempt(chat, goal, entry["method"], {}, entry)
    # A resumed goal may have multiple attempts, but recheck cannot rewrite history.
    if goal["state"] == "stopped" and state == "paused":
        state, reason = "stopped", goal["reason"]
    result["goal"] = dict(goal, state=state, reason=reason)
    return result


def run(chat, key, head, history, *, question, mode, target, source, limit, token, expression):
    """Write each attempt to the same sealed turn before advancing the search."""
    options(mode, limit)
    if not target:
        raise ValueError("Enter a goal to check.")
    prior_goal = source.get("goal") if source else None
    seed = None
    if source:
        runs = {d: p for p, d in reversed(chat.supply_runs()) if d}
        if chat._current(source, runs, {})["verdict"] == "stale":
            raise ValueError("Restore the original evidence before continuing.")
    if prior_goal:
        if prior_goal["state"] not in ("paused", "stopped") or prior_goal["mode"] != mode:
            raise ValueError("Resume a paused goal in its original mode.")
        goal = dict(prior_goal)
        base = {name: source[name] for name in ("id", "question", "created")}
        revision = source["revision"]
    else:
        if source:
            target = source["question"].removeprefix("/ask ")
            history = history[: history.index(source)]
        spec = plan(chat, target, history, source, expression(target))
        if re.search(r"\bscicert\s+certificate\b", question, re.I):
            spec["requires_scicert"] = True
        goal = dict(mode=mode, target=target, spec=spec, attempts=[])
        if source:
            goal.update(source_turn=source["id"], source_digest=source["digest"])
            if source.get("provider_digest") and _method(goal) == "numeric":
                seed = dict(model=source["model"], candidate=source["text"], provider_digest=source["provider_digest"])
        base = dict(id=secrets.token_hex(16), created=now(), question=question)
        revision = 0
    start = len(goal["attempts"])
    goal["limit"] = start + limit
    cache = {}
    event = None
    with chat.progress.track(token, goal["limit"]) as progress:
        for index in range(start, goal["limit"]):
            method = _method(goal)
            label = _LABELS[method]
            if not progress.start(index + 1, label):
                # A cancellation between the checkpoint and the next method.
                if event is None:
                    raise ValueError("Goal stopped before the next attempt.")
                goal.update(state="stopped", reason="Stopped before the next attempt. Resume when ready.")
                event.update(goal=goal, revision=revision + 1, checked=now())
                head = chat.journal.append(key, head, event)
                break
            result, entry, state, reason = _attempt(chat, goal, method, cache, seed)
            seed = None
            goal["attempts"].append(entry)
            if state == "paused" and not progress.start(index + 1, label):
                state, reason = "stopped", "Stopped after this attempt. Resume when ready."
            goal.update(state=state, reason=reason)
            revision += 1
            event = dict(base, **result, goal=goal, revision=revision, checked=now(), goal_step=True)
            head = chat.journal.append(key, head, event)
            if state != "paused":
                break
    snapshot = chat._snapshot(key)
    if snapshot["thread"]["head"] != head:
        raise ValueError("Conversation changed. Reopen it to inspect the latest result.")
    return snapshot
