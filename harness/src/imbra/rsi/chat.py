"""Verified conversations. The host alone assigns checks, never a provider or client."""

from __future__ import annotations

import hashlib
import json
import re
import secrets
import threading
from collections import Counter, defaultdict
from pathlib import Path

from imbra.harness import replay_run, run_agent
from imbra.ops import ArtifactStore
from imbra.runtime.provider_session import SessionStatus

from . import checkers, claims, conversation, experiment, goals, natural, replication, run_claims, science
from .journal import Journal, identifier, now
from .vv import encode

_AXES = ("scicert", "lean", "validation", "consistent")
_CHECKER = re.compile(
    r"(?:is scicert (?:available|installed|enabled|required|missing)|do (?:i|we|you) (?:have|need) scicert"
    r"|(?:why is |why isn't )?scicert (?:missing|unavailable|installed|enabled|working|not installed|not available)"
    r"|why (?:didn't scicert run|did scicert not run|was scicert skipped)"
    r"|can (?:i|we|you|imbra|chat|lean) (?:work|run|verify|check|prove)(?: .{1,40})? without scicert"
    r"|(?:what is|what about|where is) scicert|scicert status)[?.!]?",
    re.I,
)
_EQUATION = re.compile(r"[-.0-9+*/×÷−=<>≤≥() \t]{1,384}")
_ASK = re.compile(
    r"^(?:(?:please|can you|could you)\s+)?(?:(?:what is|what's|solve|compute|calculate|evaluate|is|check|prove|verify|/check)\s*:?\s*)?",
    re.I,
)


def _candidates(text):
    """Only whole lines are claims. Prose and surrounding context never inherit their marks."""
    for line in text.splitlines():
        line = line.strip()
        if _EQUATION.fullmatch(line) and any(c in line for c in "<>=≤≥"):
            yield line


_NUMBER = r"[-+−]?(?:[0-9]{1,40}(?:\.[0-9]{1,40})?|\.[0-9]{1,40})"
_NAMED = re.compile(rf"(?:the )?(sum|product) of ({_NUMBER}) and ({_NUMBER})", re.I)


def _expression(question):
    expr = question[_ASK.match(question).end() :].strip().removesuffix("?").strip()
    if named := _NAMED.fullmatch(expr):
        op = "+" if named[1].lower() == "sum" else "×"
        return f"{named[2]} {op} {named[3]}"
    return expr


def _numeric_answer(question, text):
    """Only bind a bare numeric response to a complete, independently parsed calculation."""
    number = text.strip()
    if not re.fullmatch(_NUMBER, number):
        return None
    expr = _expression(question)
    if _EQUATION.fullmatch(expr) and claims.solve(expr) is not None:
        return f"{expr} = {number}"
    return None


def _direct(question):
    if question.startswith("/ask "):
        return None
    expr = _expression(question)
    if _EQUATION.fullmatch(expr):
        if any(c in expr for c in "<>=≤≥"):
            return expr
        result = claims.solve(expr)
        if result:
            return result
    if question.lower().startswith("/check "):
        return question.split(maxsplit=1)[1]
    return None


def _merge(statuses):
    for key in ("failed", "unavailable", "unsupported", "unchecked"):
        if key in statuses:
            return key
    return "passed" if statuses and set(statuses) == {"passed"} else "unchecked"


def _arithmetic(text, source, question=""):
    direct = source == "arithmetic"
    numeric = None if direct else _numeric_answer(question, text)
    candidates = [text] if direct else [numeric] if numeric else list(_candidates(text))[:4]
    evidence = [dict(claims.arithmetic(x), validation="unchecked") for x in candidates]
    checks = {
        axis: _merge([c.get(axis, "unchecked") for c in evidence])
        for axis in _AXES
        if axis in ("lean", "validation") or any(axis in c for c in evidence)
    }
    if not evidence:
        detail = "No standalone arithmetic claim was found. This reply has no mathematical or empirical check."
    elif numeric:
        detail = "The number returned by the model was compared with the exact expression in your question."
    elif direct:
        detail = evidence[0]["detail"] + " This check concerns exact arithmetic only."
    else:
        detail = "Checks apply only to the equations listed below, up to four per reply. The surrounding answer is unverified."
    if "failed" in checks.values():
        verdict = "failed"
    elif (direct or numeric) and science.verdict(claims.arithmetic_axes(checks)) == "verified":
        verdict = "verified"
    elif any(c.get(k) == "passed" for c in evidence for k in _AXES):
        verdict = "partial"
    else:
        verdict = "unchecked"
    return dict(text=text, checks=checks, claims=evidence, verdict=verdict, detail=detail)


def _study(root, digest, question):
    answer = run_claims.answer(root, digest, question)
    checks = answer.pop("checks")
    text = answer.pop("text")
    status = set(checks.values())
    verdict = (
        "failed"
        if "failed" in status
        else "verified"
        if status == {"passed"}
        else "partial"
        if "passed" in status
        else "unchecked"
    )
    return dict(
        text=text,
        verdict=verdict,
        checks=checks,
        detail=answer["detail"],
        claims=[dict(expression="Held-out score agreement", **answer, **checks)],
    )


def _stale(turn, reason):
    replacement = dict(
        turn, verdict="stale", detail=reason, checks=dict.fromkeys(turn["checks"], "unchecked"), claims=[]
    )
    if "coverage" in turn:
        n = turn["coverage"]["total"]
        replacement["coverage"] = dict(total=n, verified=0, failed=0, unresolved=n)
    if turn.get("goal"):
        replacement["goal"] = dict(turn["goal"], state="stale", reason=reason, attempts=[])
    replacement.pop("correction", None)
    replacement.pop("context", None)
    return replacement


def _intact(folder, digest):
    try:
        return bool(
            folder
            and not folder.is_symlink()
            and (folder / "manifest.json").is_file()
            and not (folder / "manifest.json").is_symlink()
            and experiment.sha(folder / "manifest.json") == digest
            and hashlib.sha256(encode(experiment.inventory(folder))).hexdigest() == digest
        )
    except (OSError, ValueError, RuntimeError):
        return False


def _model_checks(text, question, catalog=None, *, sample=None, evidence=None, intent=None):
    if (
        evidence
        and evidence["checks"].get("scicert") != "passed"
        and (
            (run_claims.names_scicert(text) and run_claims.count_claim(text) is not None)
            or (intent == "count" and run_claims.names_scicert(question))
        )
    ):
        # A matching number alone cannot establish the claimed checker, including on recheck.
        count = evidence["receipt"].get("score_replays")
        if count is not None:
            correction = run_claims.public_count(count)
            report = dict(evidence, expression="SciCert attribution", detail=correction)
            report["checks"] = dict(evidence["checks"], consistent="failed")
            result = science.summarize([report], model_text=text)
            return dict(result, grounding=intent, run_digest=evidence["run_digest"], correction=correction)
    if sample or evidence:
        result = conversation.statistic(sample, text) if sample else conversation.grounded(text, evidence, intent)
        if result["coverage"]["unresolved"]:
            return conversation.include_claims(result, _model_checks(text, "", catalog))
        return result
    result = science.model_checks(text, lambda line: next(_candidates(line), None), catalog)
    if result is not None:
        return result
    result = _arithmetic(text, "model", question)
    if result["claims"]:
        if result["verdict"] == "failed" and _numeric_answer(question, text):
            result["correction"] = claims.solve(_expression(question))
        for claim in result["claims"]:
            claim["verdict"] = science.verdict(claims.arithmetic_axes(claim))
        counts = Counter(r["verdict"] for r in result["claims"])
        n = max(len(result["claims"]), sum(1 for _ in _candidates(text)))
        if n > len(result["claims"]):
            for axis in ("scicert", "lean"):
                if result["checks"].get(axis) == "passed":
                    result["checks"][axis] = "unchecked"
        result["coverage"] = dict(
            total=n,
            verified=counts["verified"],
            failed=counts["failed"],
            unresolved=n - counts["verified"] - counts["failed"],
        )
    return result


class VerifiedChat:
    """Record each turn and every recheck under an operator-owned private directory.

    supply_runs returns a list of (trusted directory, original digest) pairs, newest first.
    No model or HTTP input can choose a path, verifier or validation policy.
    """

    def __init__(
        self,
        root: Path,
        *,
        supply_runs=lambda: [],
        provider=None,
        writer=None,
        model="Local arithmetic",
        catalog=None,
        model_dir=None,
    ):
        self.journal = Journal(root)
        self.store = ArtifactStore(self.journal.root / "receipts")
        self.supply_runs = supply_runs
        self.provider = provider
        self.writer = writer
        self.model = model
        self.catalog = catalog
        self.model_dir = model_dir
        self.lock = threading.Lock()
        self.progress = goals.Progress()

    def _current(self, turn, runs, checked):
        if turn.get("artifact"):
            from . import artifacts

            try:
                artifacts.read(self.journal.root, turn["artifact"])
            except (ValueError, OSError):
                return _stale(turn, "The saved proof or certificate is missing or changed.")
        if turn.get("catalog_digest") and (
            not self.catalog or not self.catalog.current(turn["catalog_digest"], turn["asset_pins"])
        ):
            return _stale(turn, "The pinned catalog or a referenced source is missing or changed.")
        if turn.get("replica_digest"):
            replica = self.journal.root / "replicas" / turn["replica_id"]
            if replica.parent.is_symlink() or not _intact(replica, turn["replica_digest"]):
                return _stale(turn, "The independent rerun is missing or changed.")
        if turn.get("run_digest"):
            digest = turn["run_digest"]
            if digest not in checked:
                folder = runs.get(digest)
                checked[digest] = _intact(folder, digest)
            if not checked[digest]:
                return _stale(
                    turn, "Run evidence changed or became unavailable. Restoring this run requires its original digest."
                )
        for attempt in turn.get("goal", {}).get("attempts", []):
            if not attempt.get("provider_digest") or attempt["provider_digest"] == turn.get("provider_digest"):
                continue
            try:
                run = replay_run(self.store, attempt["provider_digest"])
                if (
                    run.text != attempt["candidate"]
                    or run.model != attempt["model"]
                    or run.status != SessionStatus.COMPLETED
                ):
                    raise ValueError("Changed goal proposal")
            except (ValueError, TypeError, OSError):
                return _stale(turn, "An earlier model attempt cannot be confirmed.")
        if turn.get("provider_digest"):
            try:
                run = replay_run(self.store, turn["provider_digest"])
                if run.text != turn["text"] or run.model != turn["model"] or run.status != SessionStatus.COMPLETED:
                    raise ValueError("Changed provider answer")
            except (ValueError, TypeError, OSError):
                return _stale(turn, "The original model receipt is missing or no longer agrees with this reply.")
        return turn

    def _snapshot(self, selected, auto=False):
        available = self.supply_runs()
        runs = {d: p for p, d in reversed(available) if d}
        summaries = []
        threads = {}
        checked = {}
        for key in self.journal.keys():
            try:
                head, turns, events = self.journal.load(key)
            except ValueError:
                if selected == key:
                    raise
                summaries.append(dict(id=key, title="Integrity check failed", updated="", turns=0, verified=0))
                continue
            turns = [self._current(t, runs, checked) for t in turns]
            title = " ".join(turns[0]["question"].split())[:65]
            summaries.append(
                dict(
                    id=key,
                    title=title,
                    updated=max(t["checked"] for t in turns),
                    turns=len(turns),
                    verified=sum(t["verdict"] == "verified" for t in turns),
                )
            )
            revisions = defaultdict(list)
            for item in events:
                version = item["event"]
                revisions[version["id"]].append(
                    dict(
                        revision=version["revision"],
                        checked=version["checked"],
                        digest=item["digest"],
                        verdict=version["verdict"],
                        checks=version["checks"],
                    )
                )
            for turn in turns:
                turn["prior_checks"] = revisions[turn["id"]][:-1]
                if "coverage" not in turn and turn["kind"] in ("study", "arithmetic"):
                    mark = turn["verdict"]
                    turn["coverage"] = dict(
                        total=1,
                        verified=int(mark == "verified"),
                        failed=int(mark == "failed"),
                        unresolved=int(mark not in ("verified", "failed")),
                    )
            metrics = dict(
                replies=len(turns),
                rechecks=sum(e["event"]["revision"] > 1 and not e["event"].get("goal_step") for e in events),
                goals=dict(Counter(t["goal"]["state"] for t in turns if t.get("goal"))),
                attempts=sum(len(t.get("goal", {}).get("attempts", [])) for t in turns),
                verdicts=dict(Counter(t["verdict"] for t in turns)),
                checks={
                    name: dict(Counter(t["checks"][name] for t in turns if name in t["checks"]))
                    for name in science.AXES
                },
                claims={
                    key: sum(t.get("coverage", {}).get(key, 0) for t in turns)
                    for key in ("total", "verified", "failed", "unresolved")
                },
            )
            threads[key] = dict(id=key, title=title, head=head, turns=turns, metrics=metrics)
        summaries.sort(key=lambda x: x["updated"], reverse=True)
        if auto and not selected:
            selected = next((s["id"] for s in summaries if s["id"] in threads), None)
        if selected and selected not in threads:
            raise ValueError("Conversation no longer available")
        return dict(
            threads=summaries,
            thread=threads.get(selected),
            model=self.model,
            writer=self.writer.name if self.writer else self.model if self.provider else None,
            has_run=bool(available and available[0][1]),
            science=science.menu(),
            studies=self.catalog.menu() if self.catalog else [],
        )

    def _generate(self, question, history, provider, model, *, sample=None, evidence=None, intent=None):
        if provider is None:
            raise ValueError("Select a local model for prose. You can still enter an equation or ask for RSI results.")
        # The provider sees text, never seals, evidence directories or proof credentials.
        prompt = question
        if evidence is not None:
            # Include only the replayed summary or count. Never send paths or receipts.
            if intent == "count":
                n = evidence["receipt"]["score_replays"]
                prompt = f"The experiment record shows {n} scores were checked. {question} Give just the number."
            else:
                prompt = "Study results:\n" + evidence["text"] + "\nQuestion: " + question
        elif sample and history:
            prompt = f"What is the {sample['kind'].replace('variance', 'sample variance')} of {sample['values']}?"
        elif history and not _direct(question):
            context = [dict(question=t["question"][:800], reply=t["text"][:1200]) for t in history[-4:]]
            prompt = (
                "Earlier conversation:\n" + json.dumps(context, ensure_ascii=False) + "\nNew question:\n" + question
            )
        run = run_agent(
            provider, model, prompt, store=self.store, max_steps=1, max_output_tokens=256, timeout_seconds=120
        )
        if run.status != SessionStatus.COMPLETED or not run.text.strip() or len(run.text) > 12000:
            raise ValueError("The model did not return a complete reply. Try again.")
        # A model can volunteer a concrete run claim even when the question
        # did not ask for a number. Check it only against this thread's run.
        if evidence is None and not sample and run_claims.count_claim(run.text) is not None:
            pin = next((t["run_digest"] for t in reversed(history) if t.get("run_digest")), None)
            if pin:
                folder = next((p for p, d in self.supply_runs() if d == pin), None)
                evidence = run_claims.answer(folder, pin, "/results")
                intent = "count"
        return dict(
            kind="model",
            model=model,
            provider_digest=run.digest,
            **_model_checks(run.text, question, self.catalog, sample=sample, evidence=evidence, intent=intent),
        )

    def _science(self, question, previous=None, prior=None):
        if _CHECKER.fullmatch(question):
            try:
                status = "SciCert is installed." if checkers.scicert_available() else "SciCert is not installed."
            except (ImportError, OSError, RuntimeError, ValueError):
                status = "The installed SciCert checker could not load. Its checks cannot pass."
            return dict(
                text=status + " SciCert adds optional replay receipts. Arithmetic and Lean work independently.",
                detail="This reports local verifier availability. No scientific claim was checked.",
                checks={},
                claims=[],
                verdict="unchecked",
            )
        if previous and previous.get("sample"):
            return conversation.statistic(previous["sample"])
        key = conversation.study_id(question, self.catalog)
        if key is not None:
            return science.study(self.catalog, key)
        action = conversation.intent(question, prior)
        if action in ("audit", "repeat"):
            runs = self.supply_runs()
            if previous is not None:
                digest = previous["run_digest"]
                folder = next((p for p, d in runs if d == digest), None)
            else:
                folder, digest = conversation.select_run(runs, question, prior)
            reports, extra = replication.inspect(
                folder, digest, self.journal.root, self.model_dir, action == "repeat", previous
            )
            return dict(science.summarize(reports), **extra, context=f"RSI experiment · {digest[:12]}")
        if question.startswith(("/review ", "/review\n")):
            tasks = science.review(question[7:], lambda line: next(_candidates(line), None))
        else:
            tasks = None
            if not question.startswith("/"):
                conversion = natural.conversion(question)
                tasks = [conversion] if conversion else natural.extract(question, arithmetic=_direct(question) is None)
            if tasks is None:
                tasks = science.parse(question)
        if tasks is not None:
            return science.collected(
                tasks, self.catalog if previous is None or previous.get("catalog_digest") else None
            )
        return None

    def _respond(self, question, history, provider, model):
        prior = next((t["run_digest"] for t in reversed(history) if t.get("run_digest")), None)
        action = conversation.intent(question, prior)
        if action in ("results", "count", "interpret"):
            folder, digest = conversation.select_run(self.supply_runs(), question, prior)
            if action != "results" and provider and folder and digest:
                evidence = run_claims.answer(folder, digest, "/results")
                if evidence["receipt"].get("score_replays"):
                    return self._generate(question, history, provider, model, evidence=evidence, intent=action)
            query = question if action == "results" else "/results"
            return dict(
                kind="study",
                model="Imbra V&V",
                run_digest=digest,
                run_query=query,
                context=f"RSI experiment · {digest[:12]}" if digest else "",
                **_study(folder, digest, query),
            )
        if sample := conversation.sample(question, history):
            if provider:
                return self._generate(question, history, provider, model, sample=sample)
            return dict(kind="science", model="Imbra Science", **conversation.statistic(sample))
        result = self._science(question, prior=prior)
        if result is not None:
            return dict(kind="science", model="Imbra Science", **result)
        direct = _direct(question)
        if direct is not None:
            if provider and _NAMED.fullmatch(question[_ASK.match(question).end() :].strip().removesuffix("?").strip()):
                return self._generate(question, history, provider, model)
            return dict(kind="arithmetic", model="Exact arithmetic", **_arithmetic(direct, "arithmetic"))
        return self._generate(question.removeprefix("/ask "), history, provider, model)

    def _recheck(self, previous):
        current = dict(previous)
        current.pop("digest")
        if current.get("goal"):
            current.pop("goal_step", None)
            runs = {d: p for p, d in reversed(self.supply_runs()) if d}
            if self._current(current, runs, {})["verdict"] == "stale":
                return _stale(current, "The original goal evidence could not be confirmed.")
            result = goals.recheck(self, current)
            if result["text"] != current["text"]:
                return _stale(current, "This method could not reproduce the recorded answer.")
        elif current["kind"] == "science":
            runs = {d: p for p, d in reversed(self.supply_runs())}
            if self._current(current, runs, {})["verdict"] == "stale" and current["verdict"] != "stale":
                return _stale(current, "The original inputs could not be confirmed.")
            if current.get("catalog_digest") and (
                not self.catalog or not self.catalog.current(current["catalog_digest"], current["asset_pins"])
            ):
                return _stale(current, "The original catalog or its evidence could not be confirmed.")
            try:
                result = self._science(current["question"], current)
            except (ValueError, OSError, RuntimeError, ImportError):
                return _stale(current, "Cannot replay the original evidence. Restore the approved inputs.")
            if result is None or result["text"] != current["text"]:
                return _stale(current, "This answer could not be reproduced exactly. Ask again for the new result.")
        elif current["kind"] == "study":
            digest = current["run_digest"]
            folder = next((p for p, d in self.supply_runs() if d == digest), None)
            if not folder or not digest:
                return _stale(current, "The original run is unavailable. Ask again to use the latest evidence.")
            result = _study(folder, digest, current.get("run_query", current["question"]))
            if result["text"] != current["text"]:
                return _stale(current, "Replay could not confirm this exact response. Ask again for a fresh result.")
        else:
            if current["kind"] == "model":
                if current.get("catalog_digest") and (
                    not self.catalog or not self.catalog.current(current["catalog_digest"], current["asset_pins"])
                ):
                    return _stale(current, "The original source evidence is missing or changed.")
                evidence = None
                if current.get("grounding"):
                    digest = current["run_digest"]
                    folder = next((p for p, d in self.supply_runs() if d == digest), None)
                    if not folder:
                        return _stale(current, "The original run is unavailable.")
                    evidence = run_claims.answer(folder, digest, "/results")
                    if not evidence["receipt"].get("score_replays"):
                        return _stale(current, "The original scores could not be confirmed.")
                current.pop("correction", None)
                result = _model_checks(
                    current["text"],
                    current["question"].removeprefix("/ask "),
                    self.catalog if current.get("catalog_digest") else None,
                    sample=current.get("sample"),
                    evidence=evidence,
                    intent=current.get("grounding"),
                )
            else:
                result = _arithmetic(current["text"], current["kind"])
        current.update(result)
        return current

    def request(self, body=None):
        if isinstance(body, dict) and body.get("op") in ("goal_status", "goal_stop"):
            return self.progress.control(body)
        with self.lock:
            if body is None:
                return self._snapshot("", auto=True)
            op = body.get("op") if isinstance(body, dict) else None
            if op == "open" and set(body) == {"op", "id"}:
                return self._snapshot(identifier(body["id"]))
            token = None
            if op in ("send", "goal", "pursue") and "token" in body:
                body = dict(body)
                token = identifier(body.pop("token"))
            if not (
                (op == "send" and set(body) == {"op", "id", "head", "text"})
                or (op == "recheck" and set(body) == {"op", "id", "head", "turn"})
                or (op == "artifact" and set(body) == {"op", "id", "head", "turn", "format"})
                or (op == "goal" and set(body) == {"op", "id", "head", "text", "mode", "limit"})
                or (op == "pursue" and set(body) == {"op", "id", "head", "turn", "mode", "limit"})
            ):
                raise ValueError("Invalid chat operation")
            key = body["id"]
            if key == "" and op in ("send", "goal"):
                key = secrets.token_hex(16)
                previous, history = "", []
            else:
                previous, history, _ = self.journal.load(identifier(key))
            if previous != body["head"]:
                raise ValueError("Conversation changed. Reopen it before sending.")
            if op in ("send", "goal"):
                text = body["text"]
                if (
                    not isinstance(text, str)
                    or not text.strip()
                    or len(text) > 4000
                    or re.search(r"[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f\ud800-\udfff]", text)
                ):
                    raise ValueError("Enter a message of up to 4,000 characters.")
                question = text.strip()
                goal = goals.intention(question, history)
                if op == "goal" or goal:
                    mode, target, source = goal or (body["mode"], question, None)
                    if op == "goal" and mode != body["mode"]:
                        raise ValueError("Choose the same goal type in the message and the selector.")
                    return goals.run(
                        self,
                        key,
                        previous,
                        history,
                        question=question,
                        mode=mode,
                        target=target,
                        source=source,
                        limit=body.get("limit", 4),
                        token=token,
                        expression=_expression,
                    )
                event = dict(
                    id=secrets.token_hex(16),
                    created=now(),
                    revision=1,
                    question=question,
                    **self._respond(question, history, self.provider, self.model),
                )
            else:
                target = identifier(body["turn"])
                original = next((t for t in history if t["id"] == target), None)
                if original is None:
                    raise ValueError("This message is not in the selected conversation.")
                if op == "artifact":
                    from . import artifacts

                    current = self._current(original, {d: p for p, d in reversed(self.supply_runs()) if d}, {})
                    if (
                        current["verdict"] != "verified"
                        or current.get("goal", {}).get("state") != "complete"
                        or not current.get("artifact")
                        or body["format"] not in ("primary", "zip")
                    ):
                        raise ValueError("No verified artifact is available.")
                    return artifacts.download(self.journal.root, current["artifact"], body["format"])
                if op == "pursue":
                    return goals.run(
                        self,
                        key,
                        previous,
                        history,
                        question=original["question"],
                        mode=body["mode"],
                        target=original["question"],
                        source=original,
                        limit=body["limit"],
                        token=token,
                        expression=_expression,
                    )
                event = self._recheck(original)
                event["revision"] += 1
            event["checked"] = now()
            self.journal.append(key, previous, event)
            return self._snapshot(key)
