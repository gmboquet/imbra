"""Run the installed Imbra workbench and its harness in one loopback process."""

import argparse
import fcntl
import json
import os
import re
import secrets
import subprocess
import sys
import time
import webbrowser
from pathlib import Path

KIT = Path(__file__).resolve().parent
LOCAL = "/__imbra/local"
CATALOG = "1b5f2e7cece61f7d64046f7e64440d4d13ff914edbaa933cbf0bf3d3ece3acaf"


def private(path):
    path = path.expanduser().absolute()
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    stat = path.lstat()
    if (
        path != path.resolve(strict=True)
        or not path.is_dir()
        or stat.st_uid != os.getuid()
        or stat.st_mode & 0o077
    ):
        raise ValueError("Select a private directory you own without symbolic links.")
    return path


def snapshot(home, explicit):
    from imbra.rsi.experiment import FILES, SNAPSHOT, sha

    local = home / "model"
    cache = Path.home() / ".cache/huggingface/hub/models--HuggingFaceTB--SmolLM2-135M/snapshots" / SNAPSHOT
    root = explicit or (local if local.exists() else cache)
    if not root.is_dir() and explicit is None:
        return None
    root = root.expanduser().resolve(strict=True)
    if any(not (root / f).is_file() or sha(root / f) != digest for f, digest in FILES.items()):
        raise ValueError("Install the pinned SmolLM2-135M files before using this snapshot.")
    return root


def jobs(archive, model, args):
    from rsi_host import JobRunner

    stamp = time.strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(4)
    job = archive / stamp
    if model is None:
        job.mkdir(mode=0o700)
        config = job / "jobs.json"
        config.write_text('{"jobs":[]}')
        return job, JobRunner(config, job / "state"), None
    command = [
        sys.executable,
        "-IB",
        "-m",
        "imbra",
        "rsi",
        "setup",
        "--out",
        str(job),
        "--study",
        args.study,
        "--model-dir",
        str(model),
        "--policy",
        "enforce",
        "--min-score",
        str(args.min_score),
        f"--min-gain={args.min_gain}",
        "--min-win-rate",
        str(args.min_win_rate),
    ]
    if args.quick:
        command.append("--quick")
    if args.seed is not None:
        command += ["--seed", str(args.seed)]
    paths = json.loads(subprocess.check_output(command, stdin=subprocess.DEVNULL, timeout=30))
    return job, JobRunner(Path(paths["jobs"]), Path(paths["state"])), Path(paths["report"])


def integrate(server, chat, models, study):
    from imbra import __version__

    server.unified = True
    server.files["/unified.css"] = (KIT / "unified.css").read_bytes()
    for name in ("/index.html", "/production.html"):
        html = server.files[name]
        gateway = b'<meta name="imbra-gateway" content="http://127.0.0.1:8732/">'
        if (
            html.count(gateway) != 1
            or b'content="local"' not in html
            or b'data-imbra-entry="production"' not in html
        ):
            raise ValueError("Expected the matching Imbra production workbench.")
        html = html.replace(gateway, b'<meta name="imbra-harness" content="local">')
        html = html.replace(b"</head>", b'<link rel="stylesheet" href="/unified.css"></head>')
        server.files[name] = html.replace(b" (local gateway)", b"")

    class Handler(server.RequestHandlerClass):
        def _local(self, write=False):
            if not self.allowed(write=write) or self.headers.get_all("X-Imbra-Client") != ["local"]:
                return self.reply(403)
            try:
                if write:
                    sizes = self.headers.get_all("Content-Length", [])
                    if (
                        self.headers.get_all("X-Imbra-Session") != [self.server.session]
                        or self.headers.get_all("Content-Type") != ["application/json"]
                        or "Transfer-Encoding" in self.headers
                        or len(sizes) != 1
                        or not re.fullmatch(r"[1-9][0-9]{0,2}", sizes[0])
                    ):
                        return self.reply(403)
                    from imbra.rsi.sources import loads

                    raw = self.rfile.read(int(sizes[0]))
                    data = loads(raw.decode("utf-8"))
                    if (
                        len(raw) != int(sizes[0])
                        or not isinstance(data, dict)
                        or set(data) != {"model"}
                        or not isinstance(data["model"], str)
                    ):
                        return self.reply(400)
                    models.apply(chat, data["model"])
                with models.lock:
                    response = {
                        "session": self.server.session,
                        "model": models.selected,
                        "writer": models.selected,
                        "models": models.catalog(),
                        "version": __version__,
                        "study": study,
                    }
                return self.reply(200, response)
            except (ValueError, OSError, RecursionError):
                return self.reply(422, {"message": "Select a registered local model and check the model service."})

        def do_GET(self):
            if self.path == LOCAL:
                return self._local()
            return super().do_GET()

        def do_POST(self):
            if self.path == LOCAL:
                return self._local(write=True)
            return super().do_POST()

    server.RequestHandlerClass = Handler


def serve(home, args):
    sys.path.insert(0, str(KIT / "host"))
    from imbra import __version__
    from imbra.rsi.chat_host import mount
    from imbra.rsi.sources import Catalog
    from local_models import Models
    from rsi_host import ResearchHost
    from workspace_service import Workspace, choose_folder

    if __version__ != "0.1.0a8":
        raise ValueError("Install this release's matching Imbra Harness wheel.")
    model = snapshot(home, args.model_dir)
    if model:
        os.environ["IMBRA_VERIFIED_SNAPSHOT"] = str(model)
    else:
        os.environ.pop("IMBRA_VERIFIED_SNAPSHOT", None)
    archive = private(home / "runs")
    job, runner, report = jobs(archive, model, args)
    study = (
        f"RSI · {'quick' if args.quick else args.study} · SmolLM2-135M · enforced validation"
        if model
        else "Install the SmolLM2-135M snapshot to enable RSI training."
    )
    models = Models(home, model, args.writer_model)
    catalog = Catalog(KIT / "sample-study", CATALOG)
    with ResearchHost(0, KIT / "web.zip", runner, report=report) as server:
        chat = mount(
            server, KIT, job, home / "conversations", model, catalog=catalog, embedded=True, archive=archive
        )
        models.apply(chat)
        integrate(server, chat, models, study)
        picker = choose_folder if not args.workspace else lambda: args.workspace.expanduser().absolute()
        excluded = (home, KIT, Path(sys.prefix)) + ((model,) if model else ())
        server.workspace = Workspace(home / "tasks", models, picker=picker, exclude=excluded, allow_practice=False)
        try:
            print(f"IMBRA_READY {server.origin}/", flush=True)
            if not args.no_browser:
                webbrowser.open(server.origin + "/")
            server.serve_forever()
        finally:
            server.workspace.close()


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--workspace", type=Path, help="Offer this folder when you choose Allow.")
    parser.add_argument("--model-dir", type=Path)
    parser.add_argument("--writer-model", default=os.environ.get("IMBRA_WRITER_MODEL"))
    parser.add_argument("--study", choices=("full", "measured", "interventions"), default="full")
    parser.add_argument("--quick", action="store_true")
    parser.add_argument("--seed", type=int)
    parser.add_argument("--min-score", type=float, default=0.5)
    parser.add_argument("--min-gain", type=float, default=0.0)
    parser.add_argument("--min-win-rate", type=float, default=0.0)
    args = parser.parse_args()
    home = private(Path(os.environ.get("IMBRA_HOME", Path.home() / "Imbra-Experiments/Imbra")))
    lock = os.open(home, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("Imbra is already running with this data folder.") from None
        serve(home, args)
    finally:
        os.close(lock)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    except (ValueError, ImportError, OSError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
