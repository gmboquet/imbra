"""Launch a fresh, locally verified Imbra Research job from the standalone RSI kit."""

import argparse
import json
import os
import re
import subprocess
import sys
import webbrowser
from pathlib import Path

SYNTHETIC_CATALOG = "1b5f2e7cece61f7d64046f7e64440d4d13ff914edbaa933cbf0bf3d3ece3acaf"


def main():
    kit = Path(__file__).resolve().parent
    if not (kit / "web.zip").is_file():
        raise SystemExit("Run research.py from the extracted standalone RSI kit.")
    auto = "--open-browser" in sys.argv and "--no-browser" not in sys.argv
    options = [s for s in sys.argv[1:] if s not in ("--open-browser", "--no-browser")]
    parser = argparse.ArgumentParser(add_help=False, allow_abbrev=False)
    parser.add_argument("--chat-store", type=Path, default=kit / "conversations")
    parser.add_argument(
        "--writer-model",
        metavar="NAME",
        default=os.environ.get("IMBRA_WRITER_MODEL"),
        help="installed local Ollama model for proof and certificate drafts (default IMBRA_WRITER_MODEL)",
    )
    parser.add_argument("--science-dir", type=Path)
    parser.add_argument("--science-digest")
    parser.add_argument("--run", type=Path)
    parser.add_argument("--digest")
    args, options = parser.parse_known_args(options)
    from imbra.rsi.sources import Catalog

    if (args.science_dir is None) != (args.science_digest is None):
        parser.error("Supply both --science-dir and --science-digest.")
    if args.science_dir:
        catalog = Catalog(args.science_dir, args.science_digest)
    else:
        catalog = Catalog(kit / "sample-study", SYNTHETIC_CATALOG)
    selected = None
    if args.run is not None or args.digest is not None:
        if not args.run or not re.fullmatch("[0-9a-f]{64}", args.digest or ""):
            parser.error("Provide both --run and its original --digest.")
        selected = (args.run.expanduser().resolve(strict=True), args.digest)
    if "--help" in options or "-h" in options:
        parser.print_help()
    model = argparse.ArgumentParser(add_help=False, allow_abbrev=False)
    model.add_argument("--model-dir", type=Path)
    config, _ = model.parse_known_args(options)
    result = subprocess.run([sys.executable, "-I", "-m", "imbra", "rsi", "setup", *options], stdout=subprocess.PIPE)
    if result.returncode or "--help" in sys.argv or "-h" in sys.argv:
        sys.stdout.buffer.write(result.stdout)
        raise SystemExit(result.returncode)
    paths = json.loads(result.stdout)
    from imbra.rsi.chat_host import mount

    sys.path.insert(0, str(kit / "host"))
    from rsi_host import JobRunner, ResearchHost

    runner = JobRunner(Path(paths["jobs"]), Path(paths["state"]))
    with ResearchHost(0, kit / "web.zip", runner, report=Path(paths["report"])) as server:
        mount(
            server,
            kit,
            Path(paths["jobs"]).parent,
            args.chat_store,
            config.model_dir,
            selected,
            catalog,
            writer_model=args.writer_model,
        )
        print(f"Open {server.origin}/verified/ for chat or {server.origin}/#research for experiments.", flush=True)
        print("Evidence directory", Path(paths["jobs"]).parent / "results", flush=True)
        if auto:
            webbrowser.open(server.origin + "/verified/")
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
