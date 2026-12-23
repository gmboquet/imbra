"""Publish immutable proof packets and download only the bytes checked against a sealed reference."""

from __future__ import annotations

import base64
import fcntl
import hashlib
import io
import json
import os
import re
import secrets
import shutil
import stat
import zipfile
from contextlib import contextmanager
from pathlib import Path

from .vv import encode

_CERT = "Certificate.json"
_SCHEMA = "imbra.certificate/v1"
_MAX_BYTES = 32 << 20
_COMPONENT = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,119}")
_DEVICE = re.compile(r"(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)", re.I)


def _digest(data):
    return hashlib.sha256(data).hexdigest()


def _layout(ref):
    """Validate before any path is used. Reject aliasing even on case-insensitive filesystems."""
    if (
        not isinstance(ref, dict)
        or set(ref) != {"digest", "files", "primary"}
        or not isinstance(ref["digest"], str)
        or not re.fullmatch("[a-f0-9]{64}", ref["digest"])
        or not isinstance(ref["files"], list)
        or not 1 <= len(ref["files"]) <= 128
        or not all(isinstance(name, str) for name in ref["files"])
        or ref["files"] != sorted(set(ref["files"]))
        or _CERT not in ref["files"]
        or ref["primary"] not in (_CERT, "Proof.lean")
        or ref["primary"] not in ref["files"]
    ):
        raise ValueError("Invalid proof packet reference.")
    tree = {}
    for name in ref["files"]:
        parts = name.split("/")
        if len(name) > 240 or len(parts) > 8:
            raise ValueError("Proof packet path is too long.")
        node = tree
        for i, part in enumerate(parts):
            if not _COMPONENT.fullmatch(part) or part.endswith(".") or _DEVICE.match(part):
                raise ValueError("Unsafe proof packet path.")
            if not isinstance(node, dict) or (part not in node and any(k.lower() == part.lower() for k in node)):
                raise ValueError("Conflicting proof packet paths.")
            node = node.setdefault(part, name if i == len(parts) - 1 else {})
    return tree


@contextmanager
def _directory(parent, name, create=False):
    # Journal.root is canonical. Reject substitutions in its ancestors as
    # well as final-component symlinks on every descriptor-relative open.
    if parent is None and os.path.realpath(name, strict=True) != os.path.abspath(name):
        raise ValueError("Choose the original private chat directory.")
    if create:
        try:
            os.mkdir(name, 0o700, dir_fd=parent)
        except FileExistsError:
            pass
    fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    try:
        info = os.fstat(fd)
        if info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError("Proof packet storage must be private.")
        yield fd
    finally:
        os.close(fd)


def _write(folder, tree, files):
    for name, item in tree.items():
        if isinstance(item, dict):
            os.mkdir(name, 0o700, dir_fd=folder)
            with _directory(folder, name) as child:
                _write(child, item, files)
        else:
            fd = os.open(name, os.O_WRONLY | os.O_NOFOLLOW | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=folder)
            with os.fdopen(fd, "wb") as stream:
                stream.write(files[item])
                stream.flush()
                os.fsync(fd)


def _collect(folder, tree, result, remaining):
    if set(os.listdir(folder)) != set(tree):
        raise ValueError("The proof packet inventory changed.")
    for name, item in tree.items():
        if isinstance(item, dict):
            with _directory(folder, name) as child:
                remaining = _collect(child, item, result, remaining)
            continue
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(fd)
            if (
                not stat.S_ISREG(info.st_mode)
                or info.st_uid != os.getuid()
                or info.st_nlink != 1
                or info.st_mode & 0o177
                or info.st_size > remaining
            ):
                raise ValueError("Unsafe proof packet file.")
            data = stream.read(info.st_size + 1)
            if len(data) != info.st_size:
                raise ValueError("The proof packet changed during reading.")
        result[item] = data
        remaining -= len(data)
    return remaining


def _certificate(meta, files, primary):
    return encode(dict(schema=_SCHEMA, meta=meta, files={k: _digest(v) for k, v in files.items()}, primary=primary))


def _checked(folder, tree, ref):
    files = {}
    _collect(folder, tree, files, _MAX_BYTES)
    raw = files.pop(_CERT)
    if _digest(raw) != ref["digest"]:
        raise ValueError("The certificate digest changed.")
    try:
        meta = json.loads(raw)["meta"]
        if not isinstance(meta, dict) or raw != _certificate(meta, files, ref["primary"]):
            raise ValueError("The proof packet does not match its certificate.")
    except (KeyError, TypeError, RecursionError) as exc:
        raise ValueError("Invalid certificate.") from exc
    return {_CERT: raw, **files}


def read(store: Path, ref: dict) -> dict[str, bytes]:
    tree = _layout(ref)
    with _directory(None, store) as root, _directory(root, "artifacts") as archive:
        with _directory(archive, ref["digest"]) as folder:
            return _checked(folder, tree, ref)


def _present(archive, name):
    try:
        os.stat(name, dir_fd=archive, follow_symlinks=False)
    except FileNotFoundError:
        return False
    return True


def save(store: Path, meta: dict, files: dict[str, bytes], primary: str) -> dict:
    """Build privately and verify before rename. Never replace an existing packet, even a broken one."""
    if (
        not isinstance(meta, dict)
        or not isinstance(files, dict)
        or _CERT in files
        or not all(isinstance(k, str) and isinstance(v, bytes) for k, v in files.items())
    ):
        raise ValueError("Invalid proof packet contents.")
    packet = dict(files)
    packet[_CERT] = _certificate(meta, packet, primary)
    if sum(map(len, packet.values())) > _MAX_BYTES:
        raise ValueError("The proof packet exceeds 32 MiB.")
    digest = _digest(packet[_CERT])
    ref = dict(digest=digest, files=sorted(packet), primary=primary)
    tree = _layout(ref)
    with _directory(None, store) as root, _directory(root, "artifacts", create=True) as archive:
        fcntl.flock(archive, fcntl.LOCK_EX)
        if not _present(archive, digest):
            temporary = ".packet-" + secrets.token_hex(16)
            os.mkdir(temporary, 0o700, dir_fd=archive)
            try:
                with _directory(archive, temporary) as stage:
                    _write(stage, tree, packet)
                    _checked(stage, tree, ref)
                    # A directory rename can replace a newly created empty
                    # directory. Reject even that change during staging.
                    if _present(archive, digest):
                        raise ValueError("The proof packet destination changed.")
                    os.rename(temporary, digest, src_dir_fd=archive, dst_dir_fd=archive)
            except BaseException:
                shutil.rmtree(temporary, dir_fd=archive)
                raise
        with _directory(archive, digest) as folder:
            _checked(folder, tree, ref)
    return ref


def download(store: Path, ref: dict, format: str) -> dict:
    """The transport never accepts a filename and never reopens a file after verification."""
    if format not in ("primary", "zip"):
        raise ValueError("Choose a primary file or ZIP download.")
    files = read(store, ref)
    if format == "primary":
        filename = ref["primary"]
        data = files[filename]
    else:
        filename = f"Imbra-certificate-{ref['digest'][:12]}.zip"
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as archive:
            for name, content in files.items():
                info = zipfile.ZipInfo(name)
                info.external_attr = (stat.S_IFREG | 0o600) << 16
                archive.writestr(info, content, compress_type=zipfile.ZIP_DEFLATED)
        data = buffer.getvalue()
    return dict(filename=filename, base64=base64.b64encode(data).decode("ascii"))
