"""Command line for private conversations and local evidence replay."""

import json
import os
import re
import sys
from pathlib import Path

from .science import AXES


def register(commands):
    service = commands.add_parser("science", help="prepare a local scientific evidence catalog")
    init = service.add_subparsers(dest="action", required=True).add_parser(
        "init", help="generate synthetic reference evidence and print its digest"
    )
    init.add_argument("folder", type=Path)
    chat = commands.add_parser("chat", help="ask a question or inspect a verified conversation")
    chat.add_argument("--store", type=Path, metavar="DIR", required=True, help="private conversation directory")
    chat.add_argument("--model-dir", type=Path, metavar="DIR", help="local model snapshot for prose answers")
    chat.add_argument(
        "--writer-model",
        metavar="NAME",
        default=os.environ.get("IMBRA_WRITER_MODEL"),
        help="installed local Ollama model for proof and certificate drafts (default IMBRA_WRITER_MODEL)",
    )
    chat.add_argument("--science-dir", type=Path, help="catalog directory approved for study checks")
    chat.add_argument("--science-digest", help="original SHA-256 digest of catalog.json")
    chat.add_argument(
        "--require-check",
        action="append",
        choices=AXES,
        default=[],
        help="require full verification plus this check on every reply, repeatable",
    )
    chat.add_argument(
        "--require-claim-check",
        action="append",
        choices=AXES,
        default=[],
        help="require this check on each individual claim in every reply",
    )
    chat.add_argument("--thread", metavar="ID", help="continue or inspect an existing conversation")
    chat.add_argument("--goal", choices=("verify", "prove"), help="pursue a fixed target and exit 1 unless complete")
    chat.add_argument("--attempts", type=int, metavar="N", help="attempts per goal request (1 to 8, default 4)")
    chat.add_argument("--run", type=Path, metavar="DIR", help="RSI evidence for results and replay")
    chat.add_argument("--digest", metavar="SHA", help="original SHA-256 for --run")
    chat.add_argument(
        "--require-verified",
        action="store_true",
        help="exit 1 unless every reply in the selected conversation is verified",
    )
    chat.add_argument("--json", action="store_true", help="emit full conversation state including proof evidence")
    action = chat.add_mutually_exclusive_group()
    action.add_argument("--list", action="store_true", help="list conversations")
    action.add_argument("--history", action="store_true", help="show all turns in --thread")
    action.add_argument("--recheck", metavar="TURN", help="recheck the given turn in --thread")
    action.add_argument("--pursue", metavar="TURN", help="start a goal from a reply or continue a goal in --thread")
    chat.add_argument("question", nargs="?", help="quoted question, equation, or - for standard input")


def _validate(args):
    if (args.science_dir is None) != (args.science_digest is None):
        raise ValueError("Supply both --science-dir and --science-digest.")
    if (args.require_verified or args.require_check or args.require_claim_check) and args.list:
        raise ValueError("Select one conversation to require verification.")
    if (args.run is None) != (args.digest is None):
        raise ValueError("Use --run and --digest together.")
    if args.digest is not None and not re.fullmatch("[0-9a-f]{64}", args.digest):
        raise ValueError("Use the original 64-character lowercase SHA-256 digest.")
    if args.list and args.thread is not None:
        raise ValueError("Omit --thread when listing conversations.")
    if args.attempts is not None:
        if args.goal is None and args.pursue is None:
            raise ValueError("Use --attempts with --goal or --pursue.")
        if not 1 <= args.attempts <= 8:
            raise ValueError("Choose between 1 and 8 attempts.")
    if args.goal is not None and (args.list or args.history or args.recheck is not None):
        raise ValueError("Use --goal with a question or --pursue.")
    target = args.history or args.recheck is not None or args.pursue is not None
    if target and args.thread is None:
        raise ValueError("Select a conversation with --thread for --history, --recheck or --pursue.")
    if args.list or target:
        if args.question is not None:
            raise ValueError("Omit the question when using --list, --history, --recheck or --pursue.")
    elif args.question is None:
        raise ValueError("Enter a question or select --list, --history, --recheck or --pursue.")


def _request(args):
    # The local journal needs POSIX locking. Other commands and help work without it.
    if os.name != "posix":
        raise ValueError("Private chat storage requires a POSIX system.")
    from .chat import VerifiedChat
    from .sources import Catalog
    from .writer import LocalWriter

    catalog = Catalog(args.science_dir, args.science_digest) if args.science_dir else None
    provider = None
    if args.model_dir is not None:
        from .chat_model import LocalModel

        provider = LocalModel(args.model_dir.expanduser())
    runs = [(args.run.expanduser(), args.digest)] if args.run is not None else []
    chat = VerifiedChat(
        args.store,
        supply_runs=lambda: runs,
        provider=provider,
        writer=LocalWriter(args.writer_model) if args.writer_model is not None else None,
        catalog=catalog,
        model_dir=args.model_dir,
        model=provider.name if provider is not None else "Local arithmetic",
    )
    if args.list:
        return chat.request()
    thread = {"id": "", "head": ""}
    if args.thread is not None:
        state = chat.request(dict(op="open", id=args.thread))
        if args.history:
            return state
        thread = state["thread"]
    cursor = dict(id=thread["id"], head=thread["head"])
    if args.recheck is not None:
        return chat.request(dict(op="recheck", turn=args.recheck, **cursor))
    if args.pursue is not None:
        turn = next((t for t in thread["turns"] if t["id"] == args.pursue), None)
        if turn is None:
            raise ValueError("This message is not in the selected conversation.")
        original = turn.get("goal", {}).get("mode")
        if original and args.goal and original != args.goal:
            raise ValueError("Continue the original goal mode or start a new goal.")
        mode = original or args.goal or "verify"
        return chat.request(dict(op="pursue", turn=args.pursue, mode=mode, limit=args.attempts or 4, **cursor))
    text = sys.stdin.read(4001) if args.question == "-" else args.question
    if args.goal:
        return chat.request(dict(op="goal", text=text, mode=args.goal, limit=args.attempts or 4, **cursor))
    return chat.request(dict(op="send", text=text, **cursor))


def _marks(checks):
    symbols = {"passed": "✓", "failed": "✗"}
    labels = {
        "scicert": "SciCert",
        "lean": "Lean",
        "validation": "Validation",
        "reproduced": "Reproduced",
        "sourced": "Sourced",
        "consistent": "Consistent",
    }
    return "  ".join(
        f"{symbols.get(checks[key], '·')} {label} ({checks[key]})" for key, label in labels.items() if key in checks
    )


def _current_turn(thread):
    # Continuing a paused goal can revise an earlier turn in this thread.
    return next(t for t in thread["turns"] if t["digest"] == thread["head"])


def _show_goal(turn, terminal):
    goal = turn["goal"]
    name = "Proof" if goal["mode"] == "prove" else "Verification"
    if turn["verdict"] == "stale" or goal["state"] == "stale":
        print(f"  {name} goal  stale")
        return
    count = len(goal["attempts"])
    print(f"  {name} goal  {goal['state']}  {count} {'attempt' if count == 1 else 'attempts'}")
    for line in goal["target"].splitlines():
        print(f"  Target | {terminal(line)}")
    for n, attempt in enumerate(goal["attempts"], 1):
        print(f"  Attempt {n}  {terminal(attempt['strategy'])}  {terminal(attempt['verdict'])}")
        for key in ("model", "candidate", "feedback"):
            for line in (attempt.get(key) or "").splitlines():
                print(f"    {key.capitalize()} | {terminal(line)}")
        if attempt.get("provider_digest"):
            print(f"    Model receipt SHA-256 {terminal(attempt['provider_digest'])}")
    print(f"  Goal outcome | {terminal(goal['reason'])}")


def _display(args, state, terminal):
    if args.list:
        if not state["threads"]:
            print("No conversations.")
        for row in state["threads"]:
            print(f"{row['id']}  {row['verified']}/{row['turns']} verified  {terminal(row['title'])}")
        return

    thread = state["thread"]
    print(f"Thread {thread['id']}")
    turns = thread["turns"] if args.history else [_current_turn(thread)]
    for turn in turns:
        print(f"Turn {turn['id']}  {turn['verdict']}  {terminal(turn['model'])}")
        for label, text in (("You", turn["question"]), ("Reply", turn["text"])):
            for line in text.splitlines():
                print(f"  {label} | {terminal(line)}")
        for key in ("context", "correction"):
            if turn.get(key) and turn["verdict"] != "stale":
                print("  " + ("Independent result | " if key == "correction" else "") + terminal(turn[key]))
        if turn.get("goal"):
            _show_goal(turn, terminal)
        if turn.get("artifact") and turn["verdict"] != "stale":
            artifact = turn["artifact"]
            folder = args.store.expanduser().absolute() / "artifacts" / artifact["digest"]
            print("  Artifact folder | " + terminal(str(folder)))
            print("  Primary file | " + terminal(artifact["primary"]))
            print("  Files | " + terminal(", ".join(artifact["files"])))
        print(_marks(turn["checks"]))
        print(terminal(turn["detail"]))
        if turn["kind"] == "arithmetic":
            for claim in turn["claims"]:
                for limit in claim.get("assumptions", []):
                    print("  " + terminal(limit))
        if turn["kind"] in ("model", "science") or turn.get("goal"):
            for claim in turn["claims"]:
                print(f"  {terminal(claim['expression'])}  {_marks(claim.get('checks', claim))}")
                for item in claim.get("facts", []):
                    print("    " + terminal(item["label"]) + "  " + terminal(str(item["value"])))
                for limit in claim.get("assumptions", []):
                    print("    " + terminal(limit))
        print(f"Turn SHA-256 {turn['digest']}")


def dispatch(args, terminal):
    if args.command == "science":
        from .sources import demo

        print(demo(args.folder.expanduser()))
        return 0
    _validate(args)
    previous = os.umask(0o077)
    try:
        state = _request(args)
    except ImportError as exc:
        raise ValueError(f"Missing chat dependency {exc.name}. Install the standalone RSI dependencies.") from exc
    except RuntimeError as exc:
        raise ValueError(f"Chat stopped. {exc}") from exc
    finally:
        os.umask(previous)
    if args.json:
        print(json.dumps(state, sort_keys=True, allow_nan=False))
    else:
        _display(args, state, terminal)
    if args.require_verified or args.require_check or args.require_claim_check:
        turns = state["thread"]["turns"]
        if not turns or any(t["verdict"] != "verified" for t in turns):
            print("Conversation contains replies without full verification.", file=sys.stderr)
            return 1
        for check in args.require_claim_check:
            if any(
                not t["claims"] or any(c.get("checks", c).get(check) != "passed" for c in t["claims"]) for t in turns
            ):
                print(f"Required check {check} did not pass for every claim.", file=sys.stderr)
                return 1
        for check in args.require_check:
            if any(t["checks"].get(check) != "passed" for t in turns):
                print(f"Required check {check} did not pass for every reply.", file=sys.stderr)
                return 1
    if not args.list and not args.history and args.recheck is None:
        current = _current_turn(state["thread"])
        goal = current.get("goal")
        if goal or args.goal or args.pursue:
            if not goal or goal["state"] != "complete" or current["verdict"] != "verified":
                return 1
    return 0
