"""Local, tamper-evident conversation events, including each recheck."""

from __future__ import annotations

import fcntl
import hashlib
import hmac
import json
import os
import re
import secrets
import stat
import tempfile
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from .vv import encode


def now():
    return datetime.now(timezone.utc).isoformat()


def _read(path, maximum):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as stream:
        info = os.fstat(stream.fileno())
        if (
            not stat.S_ISREG(info.st_mode)
            or info.st_nlink != 1
            or info.st_uid != os.getuid()
            or info.st_mode & 0o077
            or info.st_size > maximum
        ):
            raise ValueError("Invalid private chat file")
        return stream.read(maximum + 1)


def identifier(key):
    if not isinstance(key, str) or not re.fullmatch("[0-9a-f]{32}", key):
        raise ValueError("Select an existing conversation")
    return key


class Journal:
    """Private local seals detect edits, not an authenticated third-party signature."""

    def __init__(self, root: Path):
        root = root.expanduser().absolute()
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
        info = root.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError("Choose a private chat directory owned by this account")
        self.root = root.resolve()
        self.identity = (info.st_dev, info.st_ino)
        with self.lock():
            key = self.root / ".journal-key"
            if not key.exists():
                if list(self.root.glob("*.json")):
                    raise ValueError("Chat key unavailable. Restore the complete journal.")
                with os.fdopen(os.open(key, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as stream:
                    stream.write(secrets.token_bytes(32))
            self.key = _read(key, 32)
            if len(self.key) != 32:
                raise ValueError("Invalid chat key")

    @contextmanager
    def lock(self):
        fd = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            info = os.fstat(fd)
            if (info.st_dev, info.st_ino) != self.identity or info.st_mode & 0o077:
                raise ValueError("Chat directory changed")
            fcntl.flock(fd, fcntl.LOCK_EX)
            yield
        finally:
            os.close(fd)

    def _seal(self, thread, head):
        return hmac.digest(self.key, encode(["imbra.chat/v1", thread, head]), "sha256").hex()

    def load(self, thread):
        path = self.root / (identifier(thread) + ".json")
        try:
            data = json.loads(_read(path, 32 << 20))
            head = ""
            current = {}
            for item in data["events"]:
                event = item["event"]
                head = hashlib.sha256(encode([thread, head, event])).hexdigest()
                if not hmac.compare_digest(item["digest"], head):
                    raise ValueError("Message or evidence changed")
                key = identifier(event["id"])
                current[key] = dict(event, digest=head)
            if not current or not hmac.compare_digest(data["seal"], self._seal(thread, head)):
                raise ValueError("Untrusted chat history")
            return head, list(current.values()), data["events"]
        except (KeyError, IndexError, TypeError, OSError, ValueError, RecursionError) as exc:
            raise ValueError("Conversation integrity check failed. No verification marks are available.") from exc

    def append(self, thread, previous, event):
        with self.lock():
            path = self.root / (identifier(thread) + ".json")
            head, _, items = self.load(thread) if path.exists() else ("", [], [])
            if previous != head:
                raise ValueError("Conversation changed. Reopen it before sending.")
            digest = hashlib.sha256(encode([thread, head, event])).hexdigest()
            items.append(dict(event=event, digest=digest))
            doc = encode(dict(events=items, seal=self._seal(thread, digest)))
            if len(doc) > 32 << 20:
                raise ValueError("Conversation full. Start a new conversation.")
            with tempfile.NamedTemporaryFile(dir=self.root, delete=False) as stream:
                stream.write(doc)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(stream.name, path)
            return digest

    def keys(self):
        return [p.stem for p in self.root.glob("*.json") if re.fullmatch("[0-9a-f]{32}", p.stem)]
