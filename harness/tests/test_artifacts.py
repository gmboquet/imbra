"""Private, immutable proof packets and byte-for-byte certificate downloads."""

import base64
import hashlib
import io
import os
import zipfile
from concurrent.futures import ThreadPoolExecutor

import pytest

from imbra.rsi import artifacts
from imbra.rsi.vv import encode

META = {"target": "a = a", "checks": {"lean": "passed"}}
FILES = {
    "Proof.lean": b"theorem same (a : Nat) : a = a := rfl\n",
    "GeoLean/Finite.lean": b"import Std\n",
    "Model.txt": "A proposed proof.\n".encode(),
}
BAD = (OSError, ValueError)


def store(tmp_path):
    root = tmp_path / "chat"
    root.mkdir(mode=0o700)
    return root


def save(root):
    return artifacts.save(root, META, FILES, "Proof.lean")


@pytest.mark.parametrize("primary", ["Certificate.json", "Proof.lean"])
def test_packet_canonical_and_downloadable(tmp_path, primary):
    root = store(tmp_path)
    files = {k: v for k, v in FILES.items() if primary == "Proof.lean" or k != "Proof.lean"}
    ref = artifacts.save(root, META, files, primary)
    raw = encode(
        dict(
            schema="imbra.certificate/v1",
            meta=META,
            primary=primary,
            files={name: hashlib.sha256(data).hexdigest() for name, data in files.items()},
        )
    )
    packet = {**files, "Certificate.json": raw}
    assert ref == dict(digest=hashlib.sha256(raw).hexdigest(), files=sorted(packet), primary=primary)
    assert artifacts.read(root, ref) == packet
    assert all(not (p.stat().st_mode & 0o077) for p in root.rglob("*"))
    direct = artifacts.download(root, ref, "primary")
    assert direct["filename"] == primary
    assert base64.b64decode(direct["base64"], validate=True) == packet[primary]
    zipped = artifacts.download(root, ref, "zip")
    assert zipped == artifacts.download(root, ref, "zip") and zipped["filename"].endswith(".zip")
    with zipfile.ZipFile(io.BytesIO(base64.b64decode(zipped["base64"], validate=True))) as archive:
        assert {path: archive.read(path) for path in archive.namelist()} == packet
    with pytest.raises(ValueError):
        artifacts.download(root, ref, "Model.txt")


def test_simultaneous_saves_publish_once(tmp_path):
    root = store(tmp_path)
    with ThreadPoolExecutor(max_workers=4) as workers:
        refs = list(workers.map(save, [root] * 8))
    ref = refs[0]
    assert refs == [ref] * len(refs)
    folder = root / "artifacts" / ref["digest"]
    assert list(folder.parent.iterdir()) == [folder]
    before = (folder / "Proof.lean").stat()
    assert save(root) == ref
    assert os.path.samestat(before, (folder / "Proof.lean").stat())


@pytest.mark.parametrize(
    "path",
    [
        "../a",
        "/a",
        "a//b",
        "a/./b",
        "a/../b",
        "a\\b",
        "a\x00b",
        "ü",
        "con.txt",
        "Config.",
        "Certificate.json",
        "certificate.json",
        "GeoLean",
        "geolean/temp",
        "Proof.lean/b",
    ],
)
def test_unsafe_or_aliasing_filenames_cannot_publish(tmp_path, path):
    root = store(tmp_path)
    with pytest.raises(ValueError):
        artifacts.save(root, META, {**FILES, path: b"x"}, "Proof.lean")
    assert not (root / "artifacts").exists()


@pytest.mark.parametrize("damage", ["modified", "missing", "extra", "certificate", "public", "link", "fifo", "folder"])
def test_modified_packets_are_never_returned_or_overwritten(tmp_path, damage):
    root = store(tmp_path)
    ref = save(root)
    packet = root / "artifacts" / ref["digest"]
    target = packet / "GeoLean/Finite.lean"
    if damage == "modified":
        target.write_bytes(b"changed")
    elif damage == "missing":
        target.unlink()
    elif damage == "extra":
        (packet / "extra").write_bytes(b"x")
    elif damage == "certificate":
        (packet / "Certificate.json").write_bytes(b"{}")
    elif damage == "public":
        target.chmod(0o644)
    elif damage == "link":
        os.link(target, tmp_path / "alias")
    elif damage == "fifo":
        target.unlink()
        os.mkfifo(target, mode=0o600)
    elif damage == "folder":
        target.parent.chmod(0o755)
    with pytest.raises(BAD):
        artifacts.read(root, ref)
    for fmt in ("zip", "primary"):
        with pytest.raises(BAD):
            artifacts.download(root, ref, fmt)
    with pytest.raises(BAD):
        save(root)
    with pytest.raises(BAD):
        artifacts.read(root, ref)


@pytest.mark.parametrize("link", ["root", "archive", "packet", "nested", "member"])
def test_identical_bytes_behind_symlinks_are_rejected(tmp_path, link):
    root = store(tmp_path)
    ref = save(root)
    packet = root / "artifacts" / ref["digest"]
    original = dict(
        root=root, archive=packet.parent, packet=packet, nested=packet / "GeoLean", member=packet / "Proof.lean"
    )[link]
    moved = tmp_path / "outside"
    original.rename(moved)
    original.symlink_to(moved)
    with pytest.raises(BAD):
        artifacts.read(root, ref)
    with pytest.raises(BAD):
        save(root)
    assert original.is_symlink()


def test_malformed_or_substituted_reference(tmp_path):
    root = store(tmp_path)
    ref = save(root)
    for changes in (
        dict(primary="Certificate.json"),
        dict(digest="../packet"),
        dict(files=["Certificate.json"]),
        dict(files=[*ref["files"], "z/../../helper"]),
        dict(files=[None]),
        dict(extra=1),
    ):
        with pytest.raises(BAD):
            artifacts.download(root, dict(ref, **changes), "zip")


def test_incomplete_stage_never_published(tmp_path, monkeypatch):
    root = store(tmp_path)
    write = artifacts._write

    def corrupt(folder, tree, files):
        write(folder, tree, dict(files, **{"Proof.lean": b"changed"}))

    monkeypatch.setattr(artifacts, "_write", corrupt)
    with pytest.raises(ValueError):
        save(root)
    assert list((root / "artifacts").iterdir()) == []


def test_symlinked_store_ancestor(tmp_path):
    root = store(tmp_path)
    alias = tmp_path / "alias"
    alias.symlink_to(tmp_path)
    with pytest.raises(BAD):
        save(alias / root.name)
    assert not (root / "artifacts").exists()


def test_destination_created_during_save_is_left_alone(tmp_path, monkeypatch):
    root = store(tmp_path)
    original = artifacts._checked

    def create_destination(folder, tree, ref):
        data = original(folder, tree, ref)
        (root / "artifacts" / ref["digest"]).mkdir(mode=0o700)
        return data

    monkeypatch.setattr(artifacts, "_checked", create_destination)
    with pytest.raises(ValueError):
        save(root)
    folders = list((root / "artifacts").iterdir())
    assert len(folders) == 1 and not list(folders[0].iterdir())
