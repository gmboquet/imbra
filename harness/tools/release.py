"""Build and test a standalone candidate without publishing anything."""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from email.parser import BytesParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DOCUMENTS = ("README.md", "RSI.md", "MIXLE.md", "LICENSE", "MANIFEST.in", "pyproject.toml", "CHANGELOG.md", "RELEASE.md")
COMPONENTS = {
    "__init__.py",
    "__main__.py",
    "cli.py",
    "harness.py",
    "language",
    "ops",
    "protocols",
    "rsi",
    "runtime",
    "security",
}


def run(*args: object, cwd: Path, capture: bool = False) -> str:
    result = subprocess.run(
        [str(arg) for arg in args],
        cwd=cwd,
        check=True,
        text=True,
        timeout=120,
        stdout=subprocess.PIPE if capture else None,
        env={
            **os.environ,
            "PYTHONPATH": "",
            "SOURCE_DATE_EPOCH": os.environ.get("SOURCE_DATE_EPOCH", "1704067200"),
            "PYTHONNOUSERSITE": "1",
            "PIP_DISABLE_PIP_VERSION_CHECK": "1",
            "PIP_NO_INDEX": "1",
            "PIP_NO_CACHE_DIR": "1",
        },
    )
    return result.stdout or ""


def stage(directory: Path) -> dict[str, bytes]:
    """Exclude build products, VCS data, local credentials and unrelated projects."""
    paths = [ROOT / name for name in DOCUMENTS]
    for folder in ("tests", "tools", "examples", "src/imbra"):
        for source in (ROOT / folder).rglob("*"):
            if source.is_symlink():
                raise ValueError(f"unexpected symlink {source}")
            if not source.is_file() or "__pycache__" in source.parts or source.name == ".DS_Store":
                continue
            relative = source.relative_to(ROOT / folder)
            if folder == "src/imbra" and relative.parts[0] not in COMPONENTS:
                raise ValueError(f"unexpected package component {relative}")
            if source.suffix != ".py" and not (
                folder == "src/imbra"
                and (
                    (relative.parts[0] == "protocols" and source.suffix in {".json", ".md"})
                    or relative.as_posix() in {
                        "language/quantitative-semantics-v1.json", "rsi/measured/sources.R",
                        "rsi/chat_ui/index.html", "rsi/chat_ui/chat.js", "rsi/chat_ui/chat.css", "rsi/chat_ui/connect.js",
                        "rsi/lean/Finite.lean", "rsi/lean/NOTICE", "rsi/lean/LICENSE",
                    }
                )
            ):
                raise ValueError(f"unexpected release input {source}")
            paths.append(source)
    files = {}
    for source in sorted(paths):
        name = source.relative_to(ROOT).as_posix()
        if source.is_symlink() or not source.is_file():
            raise ValueError(f"expected regular file {name}")
        files[name] = source.read_bytes()
        target = directory / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(files[name])
    return files


def normalize_sdist(path: Path) -> None:
    """Rebuild regular entries without copying host ownership or extended metadata."""
    epoch = int(os.environ.get("SOURCE_DATE_EPOCH", "1704067200"))
    clean = path.with_suffix(".tmp")
    with (
        tarfile.open(path, "r:gz") as source,
        clean.open("xb") as raw,
        gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=epoch) as compressed,
        tarfile.open(fileobj=compressed, mode="w") as target,
    ):
        for member in source:
            if not (member.isfile() or member.isdir()):
                raise ValueError(f"unexpected source archive entry {member.name}")
            info = tarfile.TarInfo(member.name)
            info.type = member.type
            info.mode = 0o755 if member.isdir() or member.mode & 0o111 else 0o644
            info.mtime = epoch
            if member.isdir():
                target.addfile(info)
            else:
                info.size = member.size
                with source.extractfile(member) as payload:
                    target.addfile(info, payload)
    clean.replace(path)


def verify_archives(files: dict[str, bytes], sdist: Path, wheel: Path) -> str:
    expected = {name.removeprefix("src/"): data for name, data in files.items() if name.startswith("src/")}
    with zipfile.ZipFile(wheel) as archive:
        names = archive.namelist()
        (meta,) = (name for name in names if name.endswith(".dist-info/METADATA"))
        info = BytesParser().parsebytes(archive.read(meta))
        if info["Name"] != "imbra-harness" or any("extra ==" not in dep for dep in info.get_all("Requires-Dist", [])):
            raise ValueError("unexpected distribution identity or base dependency")
        version = info["Version"]
        prefix = meta.removesuffix("METADATA")
        if archive.read(prefix + "licenses/LICENSE") != files["LICENSE"]:
            raise ValueError("missing or altered license")
        payload = {name: archive.read(name) for name in names if not name.startswith(prefix)}
        if payload != expected or len(names) != len(set(names)):
            raise ValueError(f"wheel contents differ from source {expected.keys() ^ payload.keys()}")
    with tarfile.open(sdist) as archive:
        top = sdist.name.removesuffix(".tar.gz")
        members = {}
        for item in archive:
            if item.uid or item.gid or item.uname or item.gname or set(item.pax_headers) - {"path"}:
                raise ValueError(f"host metadata in source archive entry {item.name}")
            if item.isdir():
                continue
            if not item.isfile() or not item.name.startswith(top + "/") or ".." in Path(item.name).parts:
                raise ValueError(f"unexpected archive member {item.name}")
            name = item.name[len(top) + 1 :]
            if name in members or (
                name not in files
                and name not in {"PKG-INFO", "setup.cfg"}
                and not name.startswith("src/imbra_harness.egg-info/")
            ):
                raise ValueError(f"unexpected sdist entry {name}")
            members[name] = archive.extractfile(item).read()
        if any(members.get(name) != data for name, data in files.items()):
            raise ValueError(f"sdist contents differ from source {files.keys() - members.keys()}")
    return version


def smoke(wheel: Path, version: str, work: Path, source: Path) -> None:
    """Use only the built wheel in an empty environment and a foreign working directory."""
    run(sys.executable, "-I", "-m", "venv", "user", cwd=work)
    bin_dir = work / "user" / "bin"
    python = bin_dir / "python"
    cli = bin_dir / "imbra-harness"
    run(python, "-I", "-m", "pip", "install", "--no-index", wheel, cwd=work)
    run(python, "-I", "-m", "pip", "check", cwd=work)
    installed = run(cli, "--version", cwd=work, capture=True).strip()
    if installed != f"imbra-harness {version}":
        raise ValueError("installed version mismatch")
    example = run(python, "-I", source / "examples/local_run.py", cwd=work, capture=True)
    if example.strip() != "completed: {'sum': 42}":
        raise ValueError("unexpected worker result")
    run(bin_dir / "imbra-conformance", cwd=work)
    saved = run(cli, "demo", "--store", "records", "--json", cwd=work, capture=True)
    digest = json.loads(saved)["digest"]
    replayed = run(
        python, "-I", "-m", "imbra", "replay", digest, "--store", "records", "--json", cwd=work, capture=True
    )
    if saved != replayed or json.loads(saved)["run"]["text"] != "42":
        raise ValueError("installed demo did not replay")
    # Test every module in the wheel, including optional signed delegation, using dev dependencies.
    with zipfile.ZipFile(wheel) as archive:
        archive.extractall(work / "installed")
    run(
        sys.executable,
        "-I",
        "-c",
        """
import importlib, importlib.util, pathlib, pkgutil, sys
import pytest
sys.path.insert(0, str(pathlib.Path('installed').resolve()))
import imbra
if not pathlib.Path(imbra.__file__).is_relative_to(pathlib.Path('installed').resolve()):
    raise RuntimeError('wrong imbra import')
for module in pkgutil.walk_packages(imbra.__path__, 'imbra.'):
    if module.name.startswith("imbra.rsi.measured.") and importlib.util.find_spec("numpy") is None:
        continue
    importlib.import_module(module.name)
raise SystemExit(pytest.main(['-p', 'no:cacheprovider', 'source/tests']))
""",
        cwd=work,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out-dir", default=ROOT / "dist", type=Path)
    parser.add_argument("--build-only", action="store_true",
                        help="Verify archive contents for app packaging. Skip Twine and standalone test runs.")
    args = parser.parse_args()
    output = args.out_dir.resolve()
    if output.exists() and any(output.iterdir()):
        parser.error("use an empty output directory to keep release candidates separate")
    with tempfile.TemporaryDirectory(prefix="imbra-build-") as temp:
        work = Path(temp).resolve()
        source, artifacts = work / "source", work / "packages"
        files = stage(source)
        run(sys.executable, "-m", "build", "--no-isolation", "--outdir", artifacts, cwd=source)
        (wheel,) = artifacts.glob("*.whl")
        (sdist,) = artifacts.glob("*.tar.gz")
        normalize_sdist(sdist)
        version = verify_archives(files, sdist, wheel)
        if not args.build_only:
            run(sys.executable, "-m", "twine", "check", "--strict", wheel, sdist, cwd=work)
            smoke(wheel, version, work, source)
        sums = "".join(f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}\n" for p in (sdist, wheel))
        output.mkdir(parents=True, exist_ok=True)
        for artifact in (sdist, wheel):
            shutil.copyfile(artifact, output / artifact.name)
        (output / "SHA256SUMS").write_text(sums, encoding="ascii")
        print(f"Verified {version} in {output}\n{sums}", end="")


if __name__ == "__main__":
    main()
