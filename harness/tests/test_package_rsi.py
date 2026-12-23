"""The optional kit accepts only the reviewed host and verified release outputs."""

import hashlib
import importlib.util
import json
import zipfile
from pathlib import Path

import pytest

from imbra import __version__

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("package_rsi", ROOT / "tools/package_rsi.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def checksum(path):
    return f"{digest(path.read_bytes())}  {path.name}\n"


@pytest.fixture
def inputs(tmp_path, monkeypatch):
    # All fixtures live outside the checkout, just like the portable release inputs.
    app = tmp_path / "app"
    (app / "tools").mkdir(parents=True)
    (app / "package.json").write_text(json.dumps({"name": "imbra-app", "version": builder.APP_VERSION}))
    for name in builder.HOST_PINS:
        (app / name).write_text(name)
        monkeypatch.setitem(builder.HOST_PINS, name, digest(name.encode()))
    (app / "tools/unrelated.py").write_text("private")
    web = app / "dist" / builder.APP_VERSION / f"Imbra-{builder.APP_VERSION}-web.zip"
    web.parent.mkdir(parents=True)
    with zipfile.ZipFile(web, "x") as archive:
        for name in ("index.html", "production.html", "dist/src/main.js", "dist/src/unified.js"):
            archive.writestr(name, name)
    (web.parent / "SHA256SUMS-web").write_text(checksum(web))

    wheel = tmp_path / "dist" / f"imbra_harness-{__version__}-py3-none-any.whl"
    wheel.parent.mkdir()
    with zipfile.ZipFile(wheel, "x") as archive:
        for path in (ROOT / "src/imbra").rglob("*.py"):
            archive.write(path, path.relative_to(ROOT / "src"))
    (wheel.parent / "SHA256SUMS").write_text(checksum(wheel))
    return app, web, wheel


def test_kit_from_staged_inputs(inputs):
    app, web, wheel = inputs
    kit = builder.package(app, wheel.parent)
    assert (kit.parent / "SHA256SUMS").read_text() == checksum(wheel) + checksum(kit)
    with zipfile.ZipFile(kit) as archive:
        prefix = kit.stem + "/"
        files = {name.removeprefix(prefix): archive.read(name) for name in archive.namelist()}
        assert archive.getinfo(prefix + "Open Imbra RSI.command").external_attr >> 16 == 0o100755
    assert files["web.zip"] == web.read_bytes()
    assert files[wheel.name] == wheel.read_bytes()
    assert [name for name in files if name.endswith(".whl")] == [wheel.name]
    assert {name for name in files if name.startswith("host/")} == {"host/" + Path(n).name for n in builder.HOST_PINS}
    assert digest(files["sample-study/catalog.json"]).encode() in files["research.py"]
    sums = files.pop("SHA256SUMS").decode()
    assert sums == "".join(f"{digest(data)}  {name}\n" for name, data in sorted(files.items()))


@pytest.mark.parametrize("changed", ["app", "host", "web", "wheel", "duplicate", "demo"])
def test_changed_release_input_is_rejected(inputs, changed):
    app, web, wheel = inputs
    if changed == "app":
        (app / "package.json").write_text('{"name":"imbra-app","version":"0.0.0"}')
    elif changed == "duplicate":
        (web.parent / "SHA256SUMS-web").write_text(checksum(web) * 2)
    elif changed == "demo":
        with zipfile.ZipFile(web, "a") as archive:
            archive.writestr("dist/src/demo.js", b"demo")
        (web.parent / "SHA256SUMS-web").write_text(checksum(web))
    else:
        files = {"host": app / "tools/rsi.py", "web": web, "wheel": wheel}
        files[changed].write_bytes(b"changed")
    with pytest.raises(ValueError):
        builder.package(app, wheel.parent)
    assert not list(wheel.parent.glob("*.zip"))
