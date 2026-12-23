"""Assemble the optional Research kit from one Imbra checkout or staged release inputs."""

import argparse
import hashlib
import io
import json
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

LAUNCH = b"""#!/bin/sh
set -eu
umask 077
cd "$(dirname "$0")"
if [ ! -x .venv/bin/python ] || [ ! -f model/model.safetensors ]; then
    echo 'Install the environment and checkpoint first. See README.md in the kit.'
    exit 1
fi
job="runs/$(date +%Y%m%d-%H%M%S)-$$"
if [ -z "${IMBRA_WRITER_MODEL:-}" ] && [ -f writer-model.txt ]; then
    IMBRA_WRITER_MODEL="$(cat writer-model.txt)"
    export IMBRA_WRITER_MODEL
fi
exec .venv/bin/python -I research.py --open-browser --model-dir model --out "$job" --min-score 0.5 "$@"
"""
APP_VERSION = "0.2.1"
HOST_PINS = {
    "tools/rsi_host.py": "2783853032b0ccae76a4ae2e1bab05d16ed6bf1f92785a9251b35a17f14988db",
    "tools/rsi_capture.py": "21e9711bfa94555d998f5b984fb65ad05b78d3f756fa9e94f1c8ab7b637951c2",
    "tools/rsi.py": "7b1d4bb716bcfb0cf4643aa8818922e10bc145df70b86f070b6abef29cfd344b",
    "tools/rsi_jobs.py": "811ada21efba9e30c5985adbdc46822af54a03f24fe0e6a9d3f49c9a9c1a71ca",
    "tools/rsi_history.py": "c35c7bec078e1396c310d4a201bc517fcd4c567d00eb3d453c70d15743ec5ec1",
    "tools/rsi_tables.py": "f69caf3ca9de28f8772c385bb0da0a7ab6ecedceaf523d3f7d89c371c7d4c68f",
    "LICENSE": "b6deb9f8a2f4f464e2daef240f251c6fc50b87db876a52e126e36d9c4aa18e38",
    "THIRD-PARTY-NOTICES.md": "ec0addb53bb003446e794a4a365a8512186e82e14ce8ad8612ee44d36df85474",
}
ROOT = Path(__file__).resolve().parents[1]


def pinned(path, digest):
    if path.is_symlink() or not path.is_file():
        raise ValueError("Expected regular release input " + path.name)
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("Wrong release input " + path.name)
    return data


def checked(path, sums):
    entries = [line.split("  ", 1) for line in sums.read_text().splitlines()]
    pins = [entry[0] for entry in entries if entry[1:] == [path.name]]
    if len(pins) != 1:
        raise ValueError("Expected one release checksum for " + path.name)
    return pinned(path, pins[0])


def app_files(app):
    package = json.loads((app / "package.json").read_bytes())
    if package.get("name") != "imbra-app" or package.get("version") != APP_VERSION:
        raise ValueError(f"Use the Imbra App {APP_VERSION} release inputs.")
    files = {"host/" + Path(name).name: pinned(app / name, pin) for name, pin in HOST_PINS.items()}
    dist = app / "dist" / APP_VERSION
    web = checked(dist / f"Imbra-{APP_VERSION}-web.zip", dist / "SHA256SUMS-web")
    with zipfile.ZipFile(io.BytesIO(web)) as archive:
        names = archive.namelist()
        if (
            len(names) != len(set(names))
            or sum(item.file_size for item in archive.infolist()) > 64 << 20
            or not {"index.html", "production.html", "dist/src/main.js", "dist/src/unified.js"} <= set(names)
            or any(name.startswith("dist/mocks/") or name == "dist/src/demo.js" for name in names)
            or archive.testzip()
        ):
            raise ValueError("Build the production web archive with npm run package:web.")
    files["web.zip"] = web
    return files


def package(app, dist):
    (wheel,) = dist.glob("imbra_harness-*-py3-none-any.whl")
    version = wheel.name.split("-")[1]
    name = f"Imbra-RSI-{version}"
    sums = dist / "SHA256SUMS"
    files = {
        wheel.name: checked(wheel, sums),
        **app_files(app),
        "Open Imbra RSI.command": LAUNCH,
        "research.py": (ROOT / "tools/research.py").read_bytes(),
        "README.md": (ROOT / "RSI.md").read_bytes(),
        "LICENSE": (ROOT / "LICENSE").read_bytes(),
    }
    # Isolate imports from any installed harness and run the exact bytes included in the kit.
    with tempfile.TemporaryDirectory() as scratch:
        sample = Path(scratch) / "sample-study"
        verified = Path(scratch) / wheel.name
        verified.write_bytes(files[wheel.name])
        digest = subprocess.check_output(
            [
                sys.executable,
                "-IBS",
                "-c",
                "import sys; from pathlib import Path; sys.path.insert(0, sys.argv[1]); "
                "from imbra.rsi.sources import demo; print(demo(Path(sys.argv[2])))",
                verified,
                sample,
            ]
        ).strip()
        if digest != hashlib.sha256((sample / "catalog.json").read_bytes()).hexdigest().encode() or (
            b'SYNTHETIC_CATALOG = "' + digest + b'"' not in files["research.py"]
        ):
            raise ValueError("The launcher must pin the bundled synthetic catalog.")
        for asset in sample.iterdir():
            files["sample-study/" + asset.name] = asset.read_bytes()
    files["SHA256SUMS"] = "".join(f"{hashlib.sha256(b).hexdigest()}  {n}\n" for n, b in sorted(files.items())).encode()
    kit = dist / (name + ".zip")
    with zipfile.ZipFile(kit, "x", zipfile.ZIP_DEFLATED) as archive:
        for n, b in sorted(files.items()):
            info = zipfile.ZipInfo(name + "/" + n)
            info.create_system = 3
            info.external_attr = (0o100755 if n.endswith(".command") else 0o100644) << 16
            archive.writestr(info, b, compress_type=zipfile.ZIP_DEFLATED)
    with sums.open("a") as f:
        f.write(f"{hashlib.sha256(kit.read_bytes()).hexdigest()}  {kit.name}\n")
    return kit


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app-root", type=Path, default=ROOT.parent, help="Imbra source root or staged app inputs")
    parser.add_argument(
        "--dist", type=Path, default=ROOT / "dist/0.1.0a8", help="Verified harness distribution directory"
    )
    args = parser.parse_args()
    print(package(args.app_root, args.dist))


if __name__ == "__main__":
    main()
