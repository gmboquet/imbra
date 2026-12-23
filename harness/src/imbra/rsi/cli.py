"""Command line for the optional standalone RSI runtime."""

import json
import os
import secrets
import sys
from pathlib import Path

from . import experiment
from .vv import Policy


def register(commands):
    rsi = commands.add_parser("rsi", help="collect, fine-tune and check students offline")
    modes = rsi.add_subparsers(required=True, dest="action")
    for name, help_text in (("run", "run a fresh local experiment"), ("setup", "configure a one-shot Imbra App job")):
        cmd = modes.add_parser(name, help=help_text)
        cmd.add_argument("--model-dir", type=Path, required=True, help="local SmolLM2-135M snapshot")
        cmd.add_argument("--out", type=Path, required=True, help="new private directory")
        cmd.add_argument("--study", choices=("full", *experiment.STUDIES), default="full")
        cmd.add_argument("--seed", type=int, help="first history and random namespace, fresh by default")
        cmd.add_argument("--data", choices=("synthetic", "r"), default="synthetic", help="field data source")
        cmd.add_argument("--quick", action="store_true", help="two streams and two histories with all arms")
        cmd.add_argument("--policy", choices=("enforce", "audit"), default="enforce")
        cmd.add_argument("--min-score", type=float, default=0.0, help="minimum mean held-out student score")
        cmd.add_argument("--min-gain", type=float, default=0.0, help="minimum paired gain in fractional units")
        cmd.add_argument("--min-win-rate", type=float, default=0.0, help="minimum fraction of paired units won")
    for name, help_text in (
        ("verify", "repeat V&V without training"),
        ("export", "recheck and export eligible student weights"),
    ):
        cmd = modes.add_parser(name, help=help_text)
        cmd.add_argument("run", type=Path)
        cmd.add_argument("--digest", required=True, help="original run digest printed by the harness")
        if name == "export":
            cmd.add_argument("--out", required=True, type=Path)


def dispatch(args):
    def update(text):
        print(text, file=sys.stderr, flush=True)

    previous = os.umask(0o077)
    try:
        if args.action in ("run", "setup"):
            if args.seed is None:
                args.seed = secrets.randbelow(2**30)
            experiment.validate_options(args.study, args.seed, args.data, args.quick)
            policy = Policy(args.policy, args.min_score, args.min_gain, args.min_win_rate)
            if args.action == "setup":
                from .app import setup

                return setup(args)
            result = experiment.run(
                args.out, args.model_dir, args.study, args.seed, args.data, args.quick, policy, update
            )
        elif args.action == "verify":
            result = experiment.verify(args.run, args.digest, update)
        else:
            result = experiment.export(args.run, args.digest, args.out, update)
        print(json.dumps(result, sort_keys=True, allow_nan=False))
        return 0 if result["eligible"] or result["mode"] == "audit" else 1
    except ImportError as exc:
        raise ValueError("Install the standalone RSI dependencies. Missing dependency: " + str(exc)) from exc
    except (RuntimeError, KeyError, IndexError, AssertionError) as exc:
        raise ValueError("RSI checks stopped: " + str(exc)) from exc
    finally:
        os.umask(previous)
