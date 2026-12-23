"""Build deterministic ZIPs from the two freshly staged web roots."""

import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
REQUIRED = {
    "index.html", "LICENSE", "THIRD-PARTY-NOTICES.md", "styles.css",
    "dist/src/boot.js", "dist/vendor/three/three.module.js", "dist/vendor/three/LICENSE",
    "dist/src/harness-summary.js", "site.webmanifest",
}
DEVELOPMENT = re.compile(rb"/Users/(?!(?:you|example|\xe2\x80\xa6)/)[^/\s]+/|https?://(?:10\.\d+\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)")


def archive(source: Path, target: Path, demo: bool) -> None:
    files = {}
    for path in sorted(source.rglob("*")):
        if path.is_symlink():
            raise ValueError(f"Unexpected symlink in web bundle: {path}")
        if not path.is_file():
            continue
        name = path.relative_to(source).as_posix()
        data = path.read_bytes()
        if path.suffix in {".html", ".css", ".js", ".json"} and DEVELOPMENT.search(data):
            raise ValueError(f"Local development address or path in {name}")
        files[name] = data
    required = REQUIRED | ({"dist/src/demo.js", "dist/mocks/reference-gateway.js"} if demo else
                           {"dist/src/main.js", "dist/src/http-gateway.js", "production.html"})
    if missing := required - files.keys():
        raise ValueError(f"Missing browser dependencies: {sorted(missing)}")
    if demo and ("production.html" in files or "dist/src/main.js" in files):
        raise ValueError("Gateway client included in demo")
    if not demo and any(name.startswith(("dist/mocks/", "dist/vendor/reference-fixtures/"))
                        or name == "dist/src/demo.js" for name in files):
        raise ValueError("Sample material included in gateway client")
    with zipfile.ZipFile(target, "w") as output:
        for name, data in files.items():
            info = zipfile.ZipInfo(name)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            output.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    with zipfile.ZipFile(target) as result:
        if result.testzip() or set(result.namelist()) != set(files):
            raise ValueError(f"Archive verification failed: {target.name}")


def main() -> None:
    version = json.loads((ROOT / "package.json").read_text())["version"]
    if not re.fullmatch(r"\d+\.\d+\.\d+(?:-[\w.-]+)?", version):
        raise ValueError("Invalid release version")
    for command in (["python3", "tools/generate_research.py", "--check"],
                    ["python3", "tools/generate_well_logs.py", "--check"],
                    ["node", "tools/research-scenarios.mjs", "--check"],
                    ["node", "tools/local-host.mjs", "--check-assets"],
                    ["node", "tools/desktop.mjs", "stage"], ["node", "tools/site-bundle.mjs"]):
        subprocess.run(command, cwd=ROOT, check=True, timeout=25)
    dest = ROOT / "dist" / version
    dest.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest) as tmp:
        sums = []
        for label, source in [("web", "apps/desktop/dist/production"), ("demo", "site")]:
            name = f"Imbra-{version}-{label}.zip"
            path = Path(tmp) / name
            archive(ROOT / source, path, label == "demo")
            sums.append(f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {name}\n")
        (Path(tmp) / "SHA256SUMS-web").write_text("".join(sums))
        for path in Path(tmp).iterdir():
            path.replace(dest / path.name)
    print(f"Verified web archives in {dest}")


if __name__ == "__main__":
    main()
