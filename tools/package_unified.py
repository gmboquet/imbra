"""Build Imbra from the checked-out harness and production web client."""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
VERSION = "0.2.1"
HARNESS_VERSION = "0.1.0a8"
HARNESS = f"imbra_harness-{HARNESS_VERSION}-py3-none-any.whl"
MODULES = [
    "rsi.py",
    "rsi_capture.py",
    "rsi_example.py",
    "rsi_host.py",
    "rsi_jobs.py",
    "rsi_history.py",
    "rsi_tables.py",
    "workspace_actions.py",
    "workspace_agent_s.py",
    "workspace_browser.mjs",
    "workspace_computer.py",
    "workspace_folder.py",
    "workspace_inference.py",
    "workspace_intent.py",
    "workspace_knowledge.py",
    "workspace_lora.py",
    "workspace_runs.py",
    "workspace_service.py",
    "workspace_training.py",
]
INSTALL = """#!/bin/sh
set -eu
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
exec python3.11 -IB install.py "$@"
"""
OPEN = """#!/bin/sh
set -eu
cd "$(dirname "$0")"
kit=Imbra
runtime="$HOME/.local/share/Imbra/0.2.1"
if [ "$(uname -s)" = Darwin ]; then runtime="$HOME/Library/Application Support/Imbra/0.2.1"; fi
if [ -d Imbra.app ]; then kit="Imbra.app/Contents/Resources/Imbra"; fi
exec "$runtime/.venv/bin/python" -IB "$kit/launch.py" "$@"
"""


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def sums(folder):
    return "".join(
        f"{sha(p)}  {p.relative_to(folder).as_posix()}\n" for p in sorted(folder.rglob("*")) if p.is_file()
    )


def build_harness(directory):
    """Use only artifacts built in this invocation and verified against harness/src."""
    source = ROOT / "harness"
    subprocess.run(
        [sys.executable, "-IB", source / "tools/release.py", "--build-only", "--out-dir", directory],
        cwd=source,
        check=True,
    )
    wheel = directory / HARNESS
    sdist = directory / f"imbra_harness-{HARNESS_VERSION}.tar.gz"
    checksums = directory / "SHA256SUMS"
    if checksums.read_text() != "".join(f"{sha(p)}  {p.name}\n" for p in (sdist, wheel)):
        raise ValueError("The harness artifacts changed after verification.")
    # Publish the exact same wheel for independent installs.
    dest = source / "dist" / HARNESS_VERSION
    dest.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest) as temp:
        for artifact in (sdist, wheel, checksums):
            staged = Path(temp) / artifact.name
            shutil.copyfile(artifact, staged)
            os.replace(staged, dest / artifact.name)
    return wheel


def package(args, out):
    wheel = build_harness(out.parent / "python")
    dist = ROOT / "dist" / VERSION
    web = dist / f"Imbra-{VERSION}-web.zip"
    if (
        json.loads((ROOT / "package.json").read_text())["version"] != VERSION
        or f"{sha(web)}  {web.name}" not in (dist / "SHA256SUMS-web").read_text().splitlines()
    ):
        raise ValueError("Build the matching web release first.")
    with zipfile.ZipFile(web) as archive:
        if (
            "dist/src/unified.js" not in archive.namelist()
            or "dist/mocks/reference-gateway.js" in archive.namelist()
        ):
            raise ValueError("Missing the production local workbench.")
    if args.mac:
        contents = out / "Imbra.app/Contents"
        swift = ROOT / "apps/desktop/unified"
        binary = contents / "MacOS/Imbra"
        binary.parent.mkdir(parents=True)
        subprocess.run(
            [
                "/usr/bin/swiftc",
                "-swift-version",
                "5",
                "-O",
                "-target",
                "arm64-apple-macosx13.0",
                "-framework",
                "Cocoa",
                "-framework",
                "WebKit",
                swift / "Imbra.swift",
                "-o",
                binary,
                "-module-cache-path",
                out.parent / "swift-cache",
                "-warnings-as-errors",
            ],
            check=True,
        )
        shutil.copyfile(swift / "Info.plist", contents / "Info.plist")
        kit = contents / "Resources/Imbra"
        kit.mkdir(parents=True)
        shutil.copyfile(ROOT / "apps/desktop/src-tauri/icons/icon.icns", kit.parent / "icon.icns")
    else:
        kit = out / "Imbra"
        kit.mkdir(parents=True)
    shutil.copyfile(wheel, kit / wheel.name)
    shutil.copyfile(web, kit / "web.zip")
    host = kit / "host"
    host.mkdir()
    for file in MODULES:
        shutil.copyfile(TOOLS / file, host / file)
    shutil.copyfile(TOOLS / "unified/local_models.py", host / "local_models.py")
    for file in ("launch.py", "unified.css"):
        shutil.copyfile(TOOLS / "unified" / file, kit / file)
    for file in ("LICENSE", "THIRD-PARTY-NOTICES.md"):
        shutil.copyfile(ROOT / file, kit / file)
    shutil.copyfile(TOOLS / "unified/install.py", out / "install.py")
    shutil.copyfile(ROOT / "docs/unified.md", out / "README.md")
    docs = ROOT / "docs"
    for name in ("training.md", "computer.md"):
        shutil.copyfile(docs / name, out / name)
    tasks, boundary, _ = (docs / "local-tasks.md").read_text().partition("## Separate gateway host")
    if not boundary:
        raise ValueError("Check the separate gateway instructions before packaging.")
    (out / "local-tasks.md").write_text(tasks.rstrip() + "\n")
    capture = (docs / "rsi.md").read_text()
    capture = capture[capture.index("## Record a new investigation") : capture.index("## Configure local jobs")]
    relative = host.relative_to(out).as_posix() + "/"
    (out / "rsi.md").write_text(
        "# Capture and review\n\nRun these commands from the extracted directory.\n\n"
        + capture.replace("../tools/", "tools/").replace("tools/", relative)
    )
    for file, source in (("Install.command", INSTALL), ("Open in Browser.command", OPEN)):
        (out / file).write_text(source)
        (out / file).chmod(0o755)
    subprocess.run(
        [
            sys.executable,
            "-IBSc",
            (
                "import sys;from pathlib import Path;sys.path.insert(0,sys.argv[1]);"
                "from imbra.rsi.sources import demo;print(demo(Path(sys.argv[2])))"
            ),
            wheel,
            kit / "sample-study",
        ],
        check=True,
    )
    (kit / "SHA256SUMS").write_text(sums(kit))
    if args.mac:
        subprocess.run(["/usr/bin/codesign", "--force", "--sign", "-", out / "Imbra.app"], check=True)
        subprocess.run(["/usr/bin/codesign", "--verify", "--strict", out / "Imbra.app"], check=True)
    (out / "SHA256SUMS").write_text(sums(out))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mac", action="store_true", help="Also include the Apple silicon desktop host.")
    args = parser.parse_args()
    dist = ROOT / "dist" / VERSION
    name = f"Imbra-{VERSION}-" + ("macOS-arm64" if args.mac else "local")
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp) / name
        package(args, root)
        archive = dist / (name + ".zip")
        with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as z:
            for file in sorted(root.rglob("*")):
                if file.is_file():
                    z.write(file, file.relative_to(root.parent))
        with zipfile.ZipFile(archive) as z:
            if z.testzip():
                raise ValueError("Failed package verification.")
        digest = f"{sha(archive)}  {archive.name}\n"
        (dist / (name + ".sha256")).write_text(digest)
        print(digest, end="")


if __name__ == "__main__":
    main()
