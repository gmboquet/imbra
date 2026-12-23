"""Package the compiled loopback gateway, CLI and production client for Node.js."""

from __future__ import annotations

import hashlib
import json
import re
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
WEB = "apps/desktop/dist/production"
WORKSPACES = (
    "gateway/server",
    "gateway/core",
    "gateway/smartgis",
    "apps/cli",
    "apps/client-contracts/typescript",
)
RESOURCES = (
    "preview/adapters.json",
    "preview/_common.py",
    "preview/grid.py",
    "preview/seismic.py",
    "preview/vector.py",
    "preview/waveform.py",
    "knowledge/gateway.py",
    "knowledge/LICENSE",
    "image/generate.py",
    "transcribe/transcribe.py",
    "trainer/mlx_lora.py",
    "trainer/mlx_serve.py",
    "recognise/apple-vision.swift",
)
EXECUTABLE = {
    "gateway/start.mjs",
    "apps/cli/bin/imbra.mjs",
    "gateway/tools/transcribe/transcribe.py",
    "gateway/tools/image/generate.py",
    "gateway/tools/trainer/mlx_lora.py",
}
NOTICE = re.compile(r"(?:licen[sc]e|copying|notice)(?:[.-][a-z0-9.-]+)?", re.IGNORECASE)
SKIP = {
    "node_modules",
    "bin",
    "test",
    "tests",
    "__tests__",
    "examples",
    "demo",
    "docs",
    "benchmarks",
    "scripts",
    "fixtures",
    "test.js",
    "gruntfile.js",
    "eslint.config.js",
}
SENSITIVE = re.compile(
    rb"/Users/(?!(?:you|example|\xe2\x80\xa6)/)[^/\s]+/|/private/(?:var/folders|tmp)/|"
    rb"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|(?:github_pat_|ghp_|sk-)[A-Za-z0-9_-]{30,}"
)


def encode(value):
    return (
        json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n"
    ).encode()


def sha(data):
    return hashlib.sha256(data).hexdigest()


def check_name(name):
    parts = name.split("/")
    if (
        "\\" in name
        or ":" in name
        or any(not part or part.startswith(".") for part in parts)
    ):
        raise ValueError(f"Unsafe archive path {name}")


def read(root, name):
    check_name(name)
    path = root / name
    if path.resolve() != path or not path.is_file():
        raise ValueError(f"Expected a regular release file at {name}")
    data = path.read_bytes()
    if name.startswith("gateway/") and name.endswith((".js", ".mjs", ".py")):
        for host in re.findall(rb"http://([A-Za-z0-9][A-Za-z0-9.-]*)", data):
            if host not in (b"localhost", b"tauri.localhost", b"127.0.0.1"):
                raise ValueError(f"Nonlocal HTTP endpoint in {name}")
    if not name.endswith(".png") and SENSITIVE.search(data):
        raise ValueError(f"Local path or credential in {name}")
    return data


def dependencies(packages):
    """Follow npm's nearest installed dependency, including workspace links, never devDependencies."""
    pending, seen = list(WORKSPACES), set()
    while pending:
        key = pending.pop()
        if key in seen:
            continue
        seen.add(key)
        package = packages[key]
        if package.get("link"):
            if package["resolved"] not in WORKSPACES:
                raise ValueError(f"Unexpected workspace {key}")
            pending.append(package["resolved"])
            yield key
            continue
        if key not in WORKSPACES:
            yield key
        optional = set(package.get("optionalDependencies", {}))
        optional.update(
            name
            for name, meta in package.get("peerDependenciesMeta", {}).items()
            if meta.get("optional")
        )
        names = (
            set(package.get("dependencies", {}))
            | set(package.get("peerDependencies", {}))
            | optional
        )
        base = PurePosixPath(key)
        for name in sorted(names):
            # Declaration-only dependencies of the provider SDKs have no runtime files.
            if name.startswith("@types/") or name == "undici-types":
                continue
            check_name(name)
            for folder in (base, *base.parents):
                if folder.name == "node_modules":
                    continue
                candidate = str(folder / "node_modules" / name)
                if candidate in packages:
                    pending.append(candidate)
                    break
            else:
                if name not in optional:
                    raise ValueError(
                        f"Missing runtime dependency {name} required by {key}"
                    )


def production_file(relative):
    if any(part.startswith(".") or part.lower() in SKIP for part in relative.parts):
        return False
    return bool(
        NOTICE.fullmatch(relative.name)
        or relative.suffix in {".js", ".mjs", ".cjs"}
        or relative.name in {"package.json", "mappingTable.json", "db.json"}
    )


def bundle_dependencies(root, files, packages, installed):
    inventory = []
    for key in sorted(dependencies(packages)):
        check_name(key)
        record = packages[key]
        if record.get("link"):
            # A forwarding module works on ZIP extractors without symlink support.
            # Keep import.meta.url rooted in the real workspace for resource resolution.
            target = record["resolved"]
            meta = json.loads(files[f"{target}/package.json"])
            if key != "node_modules/" + meta["name"]:
                raise ValueError(f"Invalid workspace resolution {key}")
            files[f"{key}/package.json"] = encode(
                {
                    "name": meta["name"],
                    "version": meta["version"],
                    "type": "module",
                    "exports": "./index.js",
                }
            )
            entry = meta.get("main", "./dist/index.js").removeprefix("./")
            if f"{target}/{entry}" not in files:
                raise ValueError(f"Missing compiled entry point for {key}")
            files[f"{key}/index.js"] = (
                f'export * from "../../../{target}/{entry}";\n'.encode()
            )
            continue
        package_name = key.rsplit("node_modules/", 1)[-1]
        package = json.loads(read(root, f"{key}/package.json"))
        if (
            package["name"] != package_name
            or package["version"] != record["version"]
            or not record.get("integrity")
            or record["integrity"] != installed.get(key, {}).get("integrity")
            or package.get("dependencies", {}) != record.get("dependencies", {})
        ):
            raise ValueError(
                f"Run npm ci to install the locked version of {package_name}"
            )
        location = root / key
        notices = []
        for path in location.rglob("*"):
            rel = path.relative_to(location)
            if not production_file(rel) or path.is_dir():
                continue
            name = f"{key}/{rel.as_posix()}"
            files[name] = read(root, name)
            if NOTICE.fullmatch(path.name):
                notices.append(name)
        if (
            package_name == "tr46"
            and package["version"] == "0.0.3"
            and package["license"] == "MIT"
        ):
            # This release declares its author and license in package.json, without a license file.
            name = f"{key}/LICENSE"
            permission = files["LICENSE"].split(b"Permission is hereby granted", 1)[1]
            files[name] = (
                f"MIT License\n\nAuthor: {package['author']}\n\nPermission is hereby granted".encode()
                + permission
            )
            notices.append(name)
        if not notices:
            raise ValueError(f"No license notice for {key}")
        inventory.append(
            {
                "name": package_name,
                "version": package["version"],
                "license": record["license"],
                "integrity": record["integrity"],
                "notices": sorted(notices),
            }
        )
    files["gateway/dependencies.json"] = encode(inventory)


def add_contracts(root, files):
    name = "gateway/contracts/manifest.json"
    files[name] = read(root, name)
    manifest = json.loads(files[name])
    if (
        not manifest["files"]
        or sha(encode(manifest["files"]).rstrip()) != manifest["snapshot_sha256"]
    ):
        raise ValueError("Contract snapshot digest changed")
    for row in manifest["files"]:
        path = "gateway/contracts/" + row["path"]
        if not path.startswith("gateway/contracts/imbra/") or not path.endswith(
            ".json"
        ):
            raise ValueError(f"Unexpected contract {path}")
        files[path] = read(root, path)
        if sha(files[path]) != row["sha256"]:
            raise ValueError(f"Contract digest changed for {path}")


def collect(root, version):
    files = {}
    for name in (
        "LICENSE",
        "THIRD-PARTY-NOTICES.md",
        "PRIVACY.md",
        "SECURITY.md",
        "gateway/LICENSE",
        "gateway/README.md",
        "gateway/start.mjs",
        "apps/cli/bin/imbra.mjs",
        *(f"gateway/tools/{s}" for s in RESOURCES),
    ):
        files[name] = read(root, name)
    add_contracts(root, files)
    packages = json.loads((root / "package-lock.json").read_bytes())["packages"]
    installed = json.loads((root / "node_modules/.package-lock.json").read_bytes())[
        "packages"
    ]
    for workspace in WORKSPACES:
        name = f"{workspace}/package.json"
        meta = json.loads(read(root, name))
        locked = packages[workspace]
        if (
            meta["version"] != version
            or meta["name"] != locked["name"]
            or version != locked["version"]
            or meta.get("dependencies", {}) != locked.get("dependencies", {})
        ):
            raise ValueError(f"Version or lockfile mismatch in {workspace}")
        files[name] = encode(
            {
                k: v
                for k, v in meta.items()
                if k not in ("scripts", "types", "devDependencies")
            }
        )
        # Only outputs corresponding to current sources. A previous build may leave stale files.
        source = root / workspace / "src"
        for ts in source.rglob("*.ts"):
            if ts.name.endswith(".d.ts"):
                continue
            js = ts.relative_to(
                source.parent if workspace == "apps/cli" else source
            ).with_suffix(".js")
            name = f"{workspace}/dist/{js.as_posix()}"
            files[name] = read(root, name)
    bundle_dependencies(root, files, packages, installed)

    # Use the web packager's verified production inventory. Keep unlisted files out of the web root.
    dist = root / "dist" / version
    web = dist / f"Imbra-{version}-web.zip"
    if (
        f"{sha(web.read_bytes())}  {web.name}"
        not in (dist / "SHA256SUMS-web").read_text().splitlines()
    ):
        raise ValueError("Rebuild the production client with npm run package:web")
    with zipfile.ZipFile(web) as archive:
        for member in archive.namelist():
            if (
                member.startswith(("dist/mocks/", "dist/vendor/reference-fixtures/"))
                or member == "dist/src/demo.js"
            ):
                raise ValueError("Demo content in the production client")
            name = f"{WEB}/{member}"
            files[name] = read(root, name)
            if files[name] != archive.read(member):
                raise ValueError(f"Stale production web package for {name}")
    for name in (
        "gateway/server/dist/daemon.js",
        "apps/cli/dist/src/cli.js",
        f"{WEB}/index.html",
        f"{WEB}/dist/src/main.js",
    ):
        if name not in files:
            raise ValueError(f"Missing runtime file {name}")
    return files


def archive(files, target):
    checksums = "".join(
        f"{sha(data)}  {name}\n" for name, data in sorted(files.items())
    )
    with zipfile.ZipFile(target, "w") as output:
        for name, data in sorted({**files, "SHA256SUMS": checksums.encode()}.items()):
            check_name(name)
            info = zipfile.ZipInfo(f"{target.stem}/{name}")
            info.create_system = 3
            info.external_attr = (0o100755 if name in EXECUTABLE else 0o100644) << 16
            output.writestr(
                info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9
            )
    with zipfile.ZipFile(target) as result:
        if result.testzip() or len(result.namelist()) != len(files) + 1:
            raise ValueError("Gateway archive verification failed")


def main():
    version = json.loads((ROOT / "package.json").read_bytes())["version"]
    if not re.fullmatch(r"\d+\.\d+\.\d+(?:-[\w.-]+)?", version):
        raise ValueError("Invalid release version")
    dest = ROOT / "dist" / version
    files = collect(ROOT, version)
    with tempfile.TemporaryDirectory(dir=dest) as temp:
        target = Path(temp) / f"Imbra-{version}-gateway.zip"
        archive(files, target)
        checksum = target.with_suffix(".sha256")
        checksum.write_text(f"{sha(target.read_bytes())}  {target.name}\n")
        target.replace(dest / target.name)
        checksum.replace(dest / checksum.name)
        print(f"Verified {dest / target.name}")


if __name__ == "__main__":
    main()
