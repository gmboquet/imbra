"""LLM-authored goal artifacts. Drafts are data until checked against the frozen target."""

from __future__ import annotations

import json
import re
import textwrap

from imbra.harness import run_agent
from imbra.runtime.provider_session import SessionStatus

from . import artifacts, claims, lean_goal, science, sources, witness
from .vv import encode


def draft(chat, goal, prompt):
    provider = chat.writer or chat.provider
    if not provider:
        raise ValueError("Choose a local model to write this goal.")
    model = chat.writer.name if chat.writer else chat.model
    attempts = goal["attempts"]
    if attempts:
        prompt += "\nEarlier drafts were rejected for the same immutable target. Correct the errors, keeping the original statement and conditions.\n"
        for entry in attempts[-3:]:
            prompt += f"Draft:\n{entry.get('candidate', '')[:3400]}\nVerifier feedback:\n{entry['feedback'][:600]}\n"
        prompt += "Return only the corrected artifact."
    run = run_agent(provider, model, prompt, store=chat.store, max_steps=1, max_output_tokens=1200, timeout_seconds=120)
    if run.status != SessionStatus.COMPLETED or not run.text.strip() or len(run.text) > 12000:
        raise ValueError("No complete model draft was returned.")
    return dict(candidate=run.text, provider_digest=run.digest, model=run.model)


def _plain(text):
    text = text.strip()
    m = re.fullmatch(r"\x60{3}(?:lean4?|json)?[ \t]*\n(.+?)\n\x60{3}", text, re.S | re.I)
    return m[1].strip() if m else text


def _body(text):
    body = _plain(text)
    match = re.fullmatch(r"by\s*\n(.+)", body, re.S)
    if match:
        body = textwrap.dedent(match[1])
    else:
        body = body.removeprefix("by ")
    return textwrap.indent(body, "  ")


def _proof_prompt(statement):
    return (
        "Write the Lean 4.24 proof body for the following fixed theorem. Return only by followed by indented "
        "tactics, no prose, no declaration, no comments, no imports or placeholders. Use only Lean Std. "
        "For Nat, first consider exact with a matching standard lemma (such as Nat.add_mul or Nat.mul_add), "
        "or use induction with zero and succ branches. For logic use intro and exact. "
        "Allowed tactics include induction, intro, apply, exact, constructor, rw, rfl, simp, omega, grind, decide +kernel. "
        "For rational polynomial identities use grind. For closed computations use decide +kernel. "
        "Avoid ring, norm_num, native_decide, sorry, run_tac and Mathlib. "
        "If a tactic already closes the goal, omit any trailing tactic.\n" + statement + " := "
    )


def _manifest_prompt(result):
    examples = [dict(id=i, claim=c["expression"], checks=c["checks"]) for i, c in enumerate(result["claims"], 1)]
    return (
        "Write the scientific verification witness as JSON. Return one object with keys decision (accept or reject), "
        "obligations (an ordered array of objects, each with integer id and methods, a sorted array of all the "
        "check names covering that claim). Include every claim and all applicable checks. "
        "Accept only when each required check passed. No prose or extra keys. Here are the measurements:\n"
        + json.dumps(examples, ensure_ascii=False)
    )


def _rejected(reason, status="failed"):
    report = dict(expression="Model draft", detail=reason, checks={"consistent": status})
    return science.summarize([report])


def write(chat, goal, base, files, replay):
    """Return the result and the exact candidate that produced it, even for rejected drafts."""
    spec = goal["spec"]
    lean = spec["kind"] == "lean"
    proof = goal["mode"] == "prove" or lean
    if proof:
        if lean:
            header = spec["statement"]
        else:
            # Use the trusted parser's proposition only. Discard the normal one-shot proof.
            claim = base["claims"][0]
            source = claim.get("proof", "")
            if " := by" not in source or not re.search(r"\btheorem \w+", source):
                raise ValueError("No Lean proposition is available for this claim.")
            header = source.split(" := by", 1)[0]
        prompt = _proof_prompt(header)
    elif files:
        prompt = witness.prompt(files)
    else:
        prompt = _manifest_prompt(base)
    if replay is None:
        try:
            proposal = draft(chat, goal, prompt)
        except (ValueError, RuntimeError, ImportError, OSError):
            return (
                _rejected("A local model must write the draft. Check the writer model and its service.", "unavailable"),
                {},
                False,
            )
    else:
        if not replay.get("provider_digest"):
            raise ValueError("Missing model receipt.")
        proposal = {k: replay[k] for k in ("candidate", "model", "provider_digest")}
    candidate = proposal["candidate"]
    try:
        if proof:
            body = _body(candidate)
            if lean:
                report = lean_goal.check(header, body)
                result = science.summarize([report])
            else:
                lean_goal._validate(body)
                name = re.search(r"\btheorem (\w+)", header)[1]
                source = header + " := by\n" + body + f"\n#print axioms {name}\n"
                checked = claims._lean(source)
                detail = (
                    "Lean accepted the model's proof of the fixed statement."
                    if checked == "passed"
                    else (
                        "Lean rejected the draft. Use grind for variable rational identities or decide +kernel for closed comparisons."
                    )
                )
                checked_claim = dict(claim, proof=source, detail=detail, checks=dict(claim["checks"], lean=checked))
                result = science.summarize([checked_claim])
            if result["verdict"] == "verified":
                result["text"] = "Lean accepted the proof.\n\n" + result["claims"][0]["proof"]
        else:
            result = base
            raw = _plain(candidate)
            if files:
                files.update(witness.check(files, raw))
            else:
                expected = dict(
                    decision="accept",
                    obligations=[dict(id=i, methods=sorted(c["checks"])) for i, c in enumerate(base["claims"], 1)],
                )
                if encode(sources.loads(raw)) != encode(expected):
                    raise ValueError(
                        "Return the exact claim IDs and sorted method names for every claim, with decision accept."
                    )
                files["Witness.json"] = raw.encode()
            result["text"] = "The V&V certificate passed its checks.\n\n" + result["text"]
        return result, proposal, result["verdict"] != "verified"
    except (ValueError, ArithmeticError, RecursionError, TypeError) as exc:
        feedback = str(exc)[:300] if isinstance(exc, ValueError) else "The draft could not be parsed."
        return _rejected(feedback), proposal, True


def publish(chat, goal, result, proposal, files):
    """Publish only after verification. Keep the raw author output alongside every derived file."""
    primary = "Certificate.json"
    if not proposal.get("provider_digest"):
        raise ValueError("A model receipt is required.")
    files["Model.txt"] = proposal["candidate"].encode()
    files["Checks.json"] = encode(result["claims"])
    for i, c in enumerate(result["claims"], 1):
        if c.get("proof") and not files.get("Check.lean"):
            if goal["mode"] == "prove" or goal["spec"]["kind"] == "lean":
                primary = "Proof.lean"
                files[primary] = c["proof"].encode()
            else:
                files[f"Claim{i}.lean"] = c["proof"].encode()
        if c.get("program") and not files.get("Agreement.sci"):
            files[f"Claim{i}.sci"] = c["program"].encode()
            files[f"Claim{i}.receipt.json"] = encode(c["receipt"])
    meta = dict(
        mode=goal["mode"],
        target=goal["target"],
        checks=result["checks"],
        model=proposal["model"],
        provider_digest=proposal["provider_digest"],
        run_digest=result.get("run_digest"),
        catalog_digest=result.get("catalog_digest"),
        inputs=goal["spec"],
    )
    return artifacts.save(chat.journal.root, meta, files, primary)
