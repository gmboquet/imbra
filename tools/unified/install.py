"""Install the versioned local backend. This command does not start training or download a model."""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
KIT = ROOT / "Imbra.app/Contents/Resources/Imbra"
if not KIT.is_dir():
    KIT = ROOT / "Imbra"
RUNTIME = (
    Path.home() / "Library/Application Support/Imbra/0.2.1"
    if sys.platform == "darwin"
    else Path.home() / ".local/share/Imbra/0.2.1"
)
HOME = Path(os.environ.get("IMBRA_HOME", Path.home() / "Imbra-Experiments/Imbra")).expanduser()


def check():
    wheels = []
    for line in (KIT / "SHA256SUMS").read_text().splitlines():
        digest, name = line.split("  ", 1)
        path = KIT / name
        if (
            KIT not in path.resolve().parents
            or path.is_symlink()
            or hashlib.sha256(path.read_bytes()).hexdigest() != digest
        ):
            raise SystemExit(f"Damaged installation file: {name}")
        if path.suffix == ".whl":
            wheels.append(path)
    if len(wheels) != 1 or wheels[0].parent != KIT or not wheels[0].match("imbra_harness-*.whl"):
        raise SystemExit("Expected one verified Imbra Harness wheel.")
    return wheels[0]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--model-dir", type=Path, help="Copy the verified training snapshot into private app data."
    )
    parser.add_argument("--writer-model", help="Select an installed local Ollama model.")
    parser.add_argument("--wheelhouse", type=Path, help="Install entirely offline from these dependency wheels.")
    args = parser.parse_args()
    if sys.version_info[:2] != (3, 11):
        raise SystemExit("Use Python 3.11 to install the tested runtime.")
    os.umask(0o077)
    harness = check()
    RUNTIME.mkdir(mode=0o700, parents=True, exist_ok=True)
    HOME.mkdir(mode=0o700, parents=True, exist_ok=True)
    for path in (RUNTIME, HOME):
        info = path.lstat()
        if path != path.resolve() or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise SystemExit(f"Choose a private directory without links: {path}")
    venv = RUNTIME / ".venv"
    if venv.is_symlink():
        raise SystemExit("Choose a private virtual environment.")
    updating = venv.exists()
    if not updating:
        subprocess.run([sys.executable, "-I", "-m", "venv", venv], check=True)
    py = venv / "bin/python"
    if updating:
        # Replace same-version metadata before resolving the current wheel's training dependencies.
        subprocess.run(
            [py, "-Im", "pip", "install", "--no-index", "--force-reinstall", "--no-deps", harness],
            check=True,
        )
    offline = ["--no-index", "--find-links", str(args.wheelhouse.resolve(strict=True))] if args.wheelhouse else []
    subprocess.run(
        [
            py,
            "-Im",
            "pip",
            "install",
            "--disable-pip-version-check",
            "--only-binary=:all:",
            *offline,
            str(harness) + "[rsi]",
        ],
        check=True,
    )
    subprocess.run([py, "-Im", "pip", "check"], check=True)
    if args.model_dir:
        files = json.loads(
            subprocess.check_output(
                [py, "-IBc", "import json;from imbra.rsi.experiment import FILES;print(json.dumps(FILES))"]
            )
        )
        with tempfile.TemporaryDirectory(dir=HOME) as stage:
            target = HOME / "model"
            for name, sha in files.items():
                source = args.model_dir / name
                copy = Path(stage) / name
                shutil.copyfile(source, copy)
                if hashlib.sha256(copy.read_bytes()).hexdigest() != sha:
                    raise SystemExit(f"Incorrect training snapshot file: {name}")
            if target.exists() or target.is_symlink():
                if target.is_symlink() or any(
                    hashlib.sha256((target / k).read_bytes()).hexdigest() != v for k, v in files.items()
                ):
                    raise SystemExit("Existing model differs. Preserve it before installing this snapshot.")
            else:
                Path(stage).rename(target)
    if args.writer_model:
        subprocess.run(
            [
                py,
                "-IBc",
                "import sys,time;from imbra.rsi.writer import LocalWriter;LocalWriter(sys.argv[1])._installed(time.monotonic()+5)",
                args.writer_model,
            ],
            check=True,
        )
        saved = HOME / "models.json"
        data = json.loads(saved.read_bytes()) if saved.exists() else {}
        data["selected"] = args.writer_model
        data["enabled"] = sorted(set(data.get("enabled", [])) | {args.writer_model})
        with tempfile.NamedTemporaryFile(dir=HOME, delete=False) as f:
            f.write(json.dumps(data).encode())
        os.replace(f.name, saved)
    # A private example only. Never register a server in a workspace without the operator.
    example = HOME / "mixle-connection.json"
    server = {
        "command": str(py),
        "args": ["-IB", "-m", "imbra.rsi.mcp", "--runs", str(HOME / "runs")],
        "timeoutMs": 180000,
        "stopOnCancel": True,
    }
    if not example.exists():
        with example.open("x") as f:
            json.dump({"mcpServers": {"imbra": server}}, f, indent=2)
            f.write("\n")
    print("Imbra is ready. Open Imbra.app on macOS or run the browser launcher.")
    print("Local data", HOME)
    print("Python", py)


if __name__ == "__main__":
    main()
