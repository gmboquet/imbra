"""One explicitly selected directory, addressed only through directory descriptors."""

from contextlib import contextmanager
import os
from pathlib import Path
import re
import secrets
import stat
import threading
import unicodedata

from rsi_capture import MAX_FILE, require

_DIRECTORY = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY
_SENSITIVE = re.compile(r"secret|passw(?:or)?d|credential|private.key|api.key|access.token|keychain|\.pem$|\.p12$|\.key$", re.I)
_TEXT = {".txt", ".md", ".json", ".jsonl", ".csv", ".tsv", ".html", ".xml", ".log",
         ".rst", ".yaml", ".yml", ".tex", ".toml", ".geojson", ".ndjson"}


def parts(path):
    require(isinstance(path, str) and 0 < len(path) <= 600, "Use a relative file name.")
    names = path.split("/")
    require(len(names) <= 24 and all(
        name and not name.startswith(".") and name == name.strip() and len(name.encode()) <= 240
        and name.isprintable() and not _SENSITIVE.search(name)
        and not re.search(r"[\\/:]", unicodedata.normalize("NFKC", name)) for name in names
    ), "Use a relative, non-hidden path without sensitive names or parent references.")
    return names


def _regular(info):
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.getuid()
            and not info.st_mode & 0o111, "Choose a single, non-executable regular file you own.")


class Folder:
    def __init__(self, path, *, exclude=()):
        path = Path(path).absolute()
        require(path.resolve(strict=True) == path and not path.is_symlink() and path.is_dir(),
                "Choose a real directory without symbolic links.")
        home = Path.home().resolve()
        require(path != home and path not in home.parents and path not in (Path("/private/tmp"), Path("/tmp"))
                and not any(s.startswith(".") for s in path.parts)
                and not any(path == d or d in path.parents or path in d.parents for d in
                            (home / "Library" / "Keychains", Path(__file__).resolve().parents[1], *exclude)),
                "Choose a dedicated working folder outside app and system storage.")
        self.path = path
        self.identity = self._identity(path.stat())
        self.lock = threading.RLock()
        self.active = True

    @staticmethod
    def _identity(info):
        require(info.st_uid == os.getuid() and stat.S_ISDIR(info.st_mode) and not info.st_mode & 0o022,
                "Use a folder you own that others cannot modify.")
        return info.st_dev, info.st_ino

    def check(self):
        require(self.active, "Folder access ended.")

    def revoke(self):
        with self.lock:
            self.active = False

    @contextmanager
    def _directory(self, names, create=False):
        with self.lock:
            self.check()
            fd = os.open(self.path, _DIRECTORY)
            try:
                require(self._identity(os.fstat(fd)) == self.identity
                        and self.path.resolve(strict=True) == self.path, "Folder changed. Choose it again.")
                for name in names:
                    if create:
                        try:
                            os.mkdir(name, mode=0o700, dir_fd=fd)
                        except FileExistsError:
                            pass
                    child = os.open(name, _DIRECTORY, dir_fd=fd)
                    os.close(fd)
                    fd = child
                    require(self._identity(os.fstat(fd))[0] == self.identity[0], "Nested volumes are unavailable.")
                yield fd
            finally:
                os.close(fd)

    def list(self, path=""):
        with self._directory(parts(path) if path else []) as fd:
            names = []
            for name in os.listdir(fd):
                try:
                    parts(name)
                    info = os.stat(name, dir_fd=fd, follow_symlinks=False)
                    if stat.S_ISDIR(info.st_mode):
                        self._identity(info)
                        name += "/"
                    else:
                        _regular(info)
                except (OSError, ValueError):
                    continue
                names.append(name)
                require(len(names) <= 10000, "Choose a smaller folder.")
            return sorted(names)

    def read_bytes(self, path):
        *parents, name = parts(path)
        with self._directory(parents) as fd:
            with os.fdopen(os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd), "rb") as stream:
                info = os.fstat(stream.fileno())
                _regular(info)
                require(info.st_size <= MAX_FILE, "File exceeds 8 MiB.")
                data = stream.read(MAX_FILE + 1)
                require(len(data) <= MAX_FILE, "File exceeds 8 MiB.")
                return data

    def read(self, path):
        text = self.read_bytes(path).decode("utf-8")
        require("\x00" not in text, "Expected a UTF-8 text file.")
        return text

    def write(self, path, text, *, replace=False):
        *parents, name = parts(path)
        # Capture evidence is stored by digest with no extension.
        require(Path(name).suffix.lower() in _TEXT or re.fullmatch(r"[a-f0-9]{64}", name),
                "Choose a supported text or data file type.")
        require(isinstance(text, str) and "\x00" not in text and len(text.encode()) <= MAX_FILE,
                "Use UTF-8 text up to 8 MiB.")
        with self._directory(parents, create=True) as fd:
            if replace:
                try:
                    _regular(os.stat(name, dir_fd=fd, follow_symlinks=False))
                except FileNotFoundError:
                    pass
            tmp = ".new-" + secrets.token_hex(16)
            handle = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=fd)
            try:
                with os.fdopen(handle, "wb") as stream:
                    stream.write(text.encode())
                    stream.flush()
                    os.fsync(stream.fileno())
                if replace:
                    os.replace(tmp, name, src_dir_fd=fd, dst_dir_fd=fd)
                else:
                    os.link(tmp, name, src_dir_fd=fd, dst_dir_fd=fd, follow_symlinks=False)
            finally:
                try:
                    os.unlink(tmp, dir_fd=fd)
                except FileNotFoundError:
                    pass
