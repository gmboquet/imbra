"""Run a private, fixed list of local research jobs on POSIX hosts."""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import threading


def _private(path: Path, *, directory=False):
    info = path.lstat()
    expected = stat.S_ISDIR if directory else stat.S_ISREG
    if not expected(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("Job configuration and state must be private to this account.")


def _load(config: Path) -> dict:
    _private(config)
    def reject_duplicates(pairs):
        if len(dict(pairs)) != len(pairs):
            raise ValueError("Duplicate configuration key.")
        return dict(pairs)

    doc = json.loads(config.read_text(encoding="utf-8"), object_pairs_hook=reject_duplicates)
    if not isinstance(doc, dict) or not isinstance(doc.get("jobs"), list):
        raise ValueError("Expected a jobs array.")
    jobs = {}
    for job in doc["jobs"]:
        if not isinstance(job, dict) or set(job) - {'once', 'requires'} not in (
            {"id", "title", "kind", "cwd", "argv"},
            {"id", "title", "kind", "cwd", "argv", "resume_argv", "checkpoints"},
        ):
            raise ValueError("Invalid job or missing resume configuration.")
        key, title = job["id"], job["title"]
        if (not isinstance(key, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}", key)
                or key.casefold() in jobs or job["kind"] not in ("train", "evaluate", "collect")
                or not isinstance(title, str) or not title.strip() or len(title) > 120 or not title.isprintable()):
            raise ValueError("Invalid or duplicate job identity.")
        # Dependencies reference preceding, one-shot jobs. Once complete their inputs
        # remain stable, even when another host uses the same private state directory.
        needs = job.get("requires", [])
        if (type(job.get("once", False)) is not bool or not isinstance(needs, list)
                or any(not isinstance(dep, str) or dep.casefold() not in jobs
                       or jobs[dep.casefold()]["id"] != dep or not jobs[dep.casefold()].get("once")
                       for dep in needs) or len(set(needs)) != len(needs)):
            raise ValueError("Dependencies must name distinct earlier one-shot jobs.")
        if not isinstance(job["cwd"], str) or not Path(job["cwd"]).is_absolute() or not Path(job["cwd"]).is_dir():
            raise ValueError("Use an absolute working directory.")
        for name in ("argv", "resume_argv"):
            if name in job:
                args = job[name]
                if (not isinstance(args, list) or not args
                        or not all(isinstance(a, str) and "\0" not in a for a in args)
                        or not Path(args[0]).is_absolute() or not Path(args[0]).is_file()
                        or not os.access(args[0], os.X_OK)):
                    raise ValueError("Use an absolute executable and a fixed argument list.")
        if "checkpoints" in job:
            files = job["checkpoints"]
            if (not isinstance(files, list) or not files or any(
                not isinstance(f, str) or not f or "\0" in f or Path(f).is_absolute()
                or ".." in Path(f).parts or str(Path(f)) != f or f == "." for f in files
            ) or len(set(files)) != len(files)):
                raise ValueError("Checkpoints must be distinct files relative to the working directory.")
        jobs[key.casefold()] = job
    return {job["id"]: job for job in jobs.values()}


def _digest(job):
    return hashlib.sha256(json.dumps(job, sort_keys=True).encode()).hexdigest()


def _stamp(info):
    if not stat.S_ISREG(info.st_mode) or not info.st_size:
        raise ValueError("Expected a nonempty checkpoint file.")
    return [info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns]


def _checkpoint(path, hash_file):
    try:
        if path.resolve(strict=True) != path:
            return None
        before = _stamp(path.lstat())
        if not hash_file:
            return before
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as stream:
            if _stamp(os.fstat(fd)) != before:
                return None
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
            if _stamp(path.lstat()) == before:
                return [before, digest]
    except (OSError, RuntimeError, ValueError):
        return None


def _checkpoints(job, *, hash_files=False):
    """Poll using metadata. Hash bytes in the monitor before admitting a resume."""
    base = Path(job["cwd"]).resolve()
    return [_checkpoint(base / name, hash_files) for name in job.get("checkpoints", [])]


def _save(directory, record):
    with tempfile.NamedTemporaryFile(mode="w", dir=directory, delete=False) as tmp:
        json.dump(record, tmp)
        tmp.flush()
        os.fsync(tmp.fileno())
    os.replace(tmp.name, directory / "status.json")


def _read(directory):
    path = directory / "status.json"
    if not path.exists():
        return {"status": "ready", "attempt": 0, "exit_code": None}
    _private(path)
    value = json.loads(path.read_text())
    if (not isinstance(value, dict) or type(value.get("attempt")) is not int or value["attempt"] <= 0
            or value.get("status") not in ("running", "completed", "failed", "interrupted")
            or "exit_code" not in value or type(value["exit_code"]) not in (int, type(None))):
        raise ValueError("Invalid job state.")
    snapshots = value.get("checkpoints", [])
    if not isinstance(snapshots, list) or any(
        not isinstance(row, list) or len(row) != 2 or not isinstance(row[0], list)
        or len(row[0]) != 5 or not all(type(n) is int for n in row[0])
        or not isinstance(row[1], str) or not re.fullmatch(r"[0-9a-f]{64}", row[1])
        for row in snapshots
    ):
        raise ValueError("Invalid checkpoint record.")
    return value


def _resumable(record, job):
    saved = record.get("checkpoints")
    return bool(record["status"] in ("interrupted", "failed") and saved
                and _digest(job) == record.get("config")
                and _checkpoints(job) == [row[0] for row in saved])


def _public(record, job):
    row = {"id": job["id"], "title": job["title"], "kind": job["kind"],
            "status": record["status"], "attempt": record["attempt"],
            "exit_code": record["exit_code"], "can_resume": _resumable(record, job)}
    if job.get("once"):
        row["can_start"] = row["status"] not in ("completed", "running") and not row["can_resume"]
    return row


class JobRunner:
    """The host must keep the config, state and working directories outside its web root."""

    def __init__(self, config: Path, state: Path):
        if os.name != "posix":
            raise ValueError("The job host requires POSIX file locking.")
        self.config = config.absolute()
        self.jobs = _load(self.config)
        self.workdirs = tuple(Path(job["cwd"]).resolve() for job in self.jobs.values())
        self.state = state.absolute()
        self.state.mkdir(mode=0o700, parents=True, exist_ok=True)
        _private(self.state, directory=True)

    def list_jobs(self) -> list[dict]:
        result = {}
        for key, job in self.jobs.items():
            row = self._access(job, None)
            for dep in job.get("requires", []):
                if result[dep]["status"] != "completed":
                    row.update(blocked=dep, can_resume=False, can_start=False)
                    break
            result[key] = row
        return list(result.values())

    def start(self, job_id: str, resume: bool) -> dict:
        if not isinstance(job_id, str) or job_id not in self.jobs or type(resume) is not bool:
            raise ValueError("Choose a configured job and launch mode.")
        job = self.jobs[job_id]
        if _load(self.config) != self.jobs:
            raise ValueError("Job configuration changed. Restart the job host.")
        if job.get("requires") and next(j for j in self.list_jobs() if j["id"] == job_id).get("blocked"):
            raise ValueError("Finish the prerequisite first.")
        return self._access(job, resume)

    def _access(self, job, resume):
        import fcntl
        directory = self.state / job["id"]
        directory.mkdir(mode=0o700, exist_ok=True)
        _private(directory, directory=True)
        fd = os.open(directory / "active.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        try:
            try:
                mode = fcntl.LOCK_SH if resume is None else fcntl.LOCK_EX
                fcntl.flock(fd, mode | fcntl.LOCK_NB)
            except BlockingIOError:
                if resume is not None:
                    raise ValueError("This job is already running.")
                # A terminal snapshot is usable only once the monitor releases its lock.
                active = _read(directory)
                active.update(status="running", exit_code=None)
                return _public(active, job)
            prior = _read(directory)
            if prior["status"] == "running":
                # The monitor and job both exited without a verified final snapshot.
                prior.update(status="interrupted", checkpoints=[])
            if job.get("once") and prior["attempt"] and prior.get("config") != _digest(job):
                raise ValueError("A one-shot job changed. Choose a fresh state directory.")
            row = _public(prior, job)
            if resume is None:
                return row
            if not resume and not row.get("can_start", True):
                raise ValueError("This job has already finished or has a saved checkpoint.")
            if resume and not _resumable(prior, job):
                raise ValueError("Resume requires unchanged job settings and verified checkpoints.")
            record = {"attempt": prior["attempt"] + 1, "status": "running", "exit_code": None,
                      "config": _digest(job), "resume": resume, "prior": prior.get("checkpoints", [])}
            attempt = directory / f"attempt-{record['attempt']}"
            try:
                attempt.mkdir(mode=0o700)
            except FileExistsError:
                raise ValueError("Attempt directory already exists. Check job state.") from None
            _save(directory, record)
            # Pass the locked descriptor to a detached monitor so a host restart cannot launch a duplicate.
            env = {k: os.environ[k] for k in ("HOME", "LANG", "PATH", "TMPDIR") if k in os.environ}
            env.update(IMBRA_RSI_JOB_ID=job["id"], IMBRA_RSI_JOB_STATE=str(directory),
                       IMBRA_RSI_ATTEMPT_DIR=str(attempt), IMBRA_RSI_ATTEMPT=str(record["attempt"]))
            try:
                output = os.open(attempt / "output.log", os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                with os.fdopen(output, "wb") as log:
                    monitor = subprocess.Popen(
                        [sys.executable, "-I", str(Path(__file__).resolve()), str(self.config), str(fd)],
                        stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, env=env,
                        pass_fds=(fd,), start_new_session=True, umask=0o077)
            except OSError:
                record.update(status="failed")
                _save(directory, record)
                raise ValueError("The job could not be started.") from None
            threading.Thread(target=monitor.wait, daemon=True).start()
            return _public(record, job)
        finally:
            os.close(fd)


def _monitor(config, fd):
    directory = Path(os.environ["IMBRA_RSI_JOB_STATE"])
    record = _read(directory)
    try:
        job = _load(config)[os.environ["IMBRA_RSI_JOB_ID"]]
        if record["config"] != _digest(job):
            raise ValueError("Job configuration changed.")
        resume = record["resume"]
        if resume and _checkpoints(job, hash_files=True) != record["prior"]:
            raise ValueError("Checkpoint verification failed.")
        before = _checkpoints(job)
        outcome = subprocess.run(job["resume_argv" if resume else "argv"], cwd=job["cwd"], pass_fds=(fd,))
        code = outcome.returncode
        record.update(exit_code=code, status="completed" if code == 0 else "interrupted" if code < 0 else "failed")
        if code and before:
            after = _checkpoints(job)
            # A fresh launch cannot claim stale output from an earlier training run.
            if all(after) and (resume or all(a != b for a, b in zip(before, after))):
                snapshot = _checkpoints(job, hash_files=True)
                if all(snapshot) and [row[0] for row in snapshot] == after:
                    record["checkpoints"] = snapshot
    except (KeyError, ValueError, OSError) as exc:
        print("Unable to run job:", exc)
        record.update(status="failed")
    finally:
        record.pop("prior", None)
        _save(directory, record)


if __name__ == "__main__":
    _monitor(Path(sys.argv[1]), int(sys.argv[2]))
