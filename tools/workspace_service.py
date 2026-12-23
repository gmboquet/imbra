"""Launcher-managed local tasks. Grants live in memory, named agents have a private journal."""

import json
import os
from pathlib import Path
import queue
import re
import secrets
import sqlite3
import subprocess
import threading
import time

from rsi_capture import canonical, digest, load_json, require
from workspace_actions import dispatch, parse_request
from workspace_computer import APPLICATIONS
from workspace_folder import Folder


def choose_folder():
    message = ("Choose a working folder for Imbra. Allow local tasks to read and change its files "
               "and run experiments without additional prompts until you disconnect or stop Imbra.")
    script = 'POSIX path of (choose folder with prompt ' + json.dumps(message) + ')'
    result = subprocess.run(["/usr/bin/osascript", "-e", script], stdin=subprocess.DEVNULL,
                            capture_output=True, text=True, timeout=150)
    require(result.returncode == 0 and result.stdout, "Folder selection cancelled.")
    return Path(result.stdout.removesuffix("\n"))


class Access:
    """Recheck the folder and the current task before every effect."""

    def __init__(self, folder, stop):
        self.folder, self.stop = folder, stop

    def check(self):
        require(not self.stop.is_set(), "Task stopped.")
        self.folder.check()

    def read(self, path):
        self.check()
        return self.folder.read(path)

    def read_bytes(self, path):
        self.check()
        return self.folder.read_bytes(path)

    def list(self, path=""):
        self.check()
        return self.folder.list(path)

    def write(self, path, text, *, replace=False):
        with self.folder.lock:
            self.check()
            self.folder.write(path, text, replace=replace)


class Workspace:
    def __init__(self, state, inference, *, picker=choose_folder, practice=None, exclude=(), allow_practice=True):
        self.allow_practice = allow_practice
        self.state = Path(state)
        self.state.mkdir(mode=0o700, exist_ok=True)
        info = self.state.lstat()
        require(self.state.resolve() == self.state and self.state.is_dir() and info.st_uid == os.getuid()
                and not info.st_mode & 0o077, "Choose a private task journal.")
        self.exclude = (self.state, *exclude)
        self.picker, self.practice, self.inference = picker, practice, inference
        self.grants, self.active, self.pending = {}, {}, {}
        self.lock = threading.RLock()
        self.selection = threading.Lock()
        self.jobs = queue.Queue()
        path = self.state / "agents.sqlite"
        require(not path.is_symlink(), "Invalid agent journal.")
        self.db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self.db.execute("""CREATE TABLE IF NOT EXISTS tasks (
            id TEXT PRIMARY KEY, folder TEXT, name TEXT, model TEXT, steps TEXT, next INTEGER,
            status TEXT, detail TEXT, result TEXT, modified REAL)""")
        self.db.execute("UPDATE tasks SET status='interrupted',detail='Check the last output before resuming.' "
                        "WHERE status IN ('queued','running')")
        self.worker = threading.Thread(target=self._work, daemon=True)
        self.worker.start()

    def close(self):
        with self.lock:
            for _, folder in self.grants.values():
                folder.revoke()
            self.grants.clear()
            self.pending.clear()
            self.jobs.put(None)
        self.worker.join(timeout=2)
        if not self.worker.is_alive():
            self.db.close()

    def _grant(self):
        require(self.selection.acquire(blocking=False), "Finish the current folder choice.")
        try:
            folder = Folder(self.picker(), exclude=self.exclude)
            identity = digest(canonical([str(folder.path), *folder.identity]))
            token = secrets.token_hex(32)
            with self.lock:
                require(len(self.grants) < 24, "Disconnect another folder before opening a new one.")
                self.grants[token] = (identity, folder)
                return {"grant": token, "folder": folder.path.name, "tasks": self._list(identity)}
        finally:
            self.selection.release()

    def _list(self, identity):
        return [dict(id=i, name=name, model=model, status=status, detail=detail, index=index,
                     count=len(load_json(steps)), result=load_json(result))
                for i, name, model, status, detail, index, steps, result in self.db.execute(
                    "SELECT id,name,model,status,detail,next,steps,result FROM tasks WHERE folder=? "
                    "ORDER BY modified DESC LIMIT 40", (identity,))]

    def _get(self, identity, job):
        rows = self.db.execute("SELECT status, name, model, steps, next FROM tasks WHERE id=? AND folder=?",
                               (job, identity)).fetchone()
        require(rows is not None, "Unknown task.")
        return rows

    def _set(self, job, status, detail):
        self.db.execute("UPDATE tasks SET status=?, detail=?, modified=? WHERE id=?",
                        (status, detail[:500], time.time(), job))

    def _queue(self, token, job):
        require(len(self.active) < 32, "The local task queue is full.")
        self.active[job] = (token, threading.Event())
        self._set(job, "queued", "Queued")
        self.jobs.put(job)
        return {"id": job}

    def _submit(self, token, identity, name, model, steps, *, desktop=False):
        require(len(self.active) < 32 and (not desktop or not self.active), "Wait for other tasks to finish.")
        job = secrets.token_hex(12)
        self.db.execute("INSERT INTO tasks VALUES(?,?,?,?,?,0,'queued','','{}',?)",
                        (job, identity, name, model, canonical(steps).decode(), time.time()))
        return self._queue(token, job)

    def _desktop(self, token, model, args):
        app = args.get("application")
        task = args.get("task")
        limit = args.get("max_steps", 3)
        require(app in APPLICATIONS and isinstance(task, str) and task.strip() and len(task) <= 1000
                and args.get("engine", "agent-s") == "agent-s"
                and type(limit) is int and 1 <= limit <= 8 and set(args) <= {"application","task","max_steps","engine"},
                "Specify an application, a short desktop task and at most eight actions.")
        consent = secrets.token_hex(32)
        self.pending[token] = (consent, time.monotonic() + 90, model,
                               {"application": app, "task": task, "max_steps": limit})
        return dict(consent=consent, application=APPLICATIONS[app], bundle=app, task=task, limit=limit, model=model)

    def request(self, data):
        require(isinstance(data, dict), "Invalid request.")
        op, token = data.get("op"), data.get("grant")
        if op == "grant":
            require(set(data) == {"op"}, "Only the local picker can select a working folder.")
            return self._grant()
        if op == "models":
            return self.inference.request("catalog")
        if op == "add":
            require(set(data) == {"op","model"} and isinstance(data["model"], str), "Choose a local model.")
            return self.inference.request("add", model=data["model"])
        if op == "parse":
            action, args = parse_request(data["text"])
            return {"action": action, "model": args.get("model") if action == "add_model" else None}
        with self.lock:
            require(isinstance(token, str) and token in self.grants, "Choose a working folder again.")
            identity, folder = self.grants[token]
            if op == "revoke":
                folder.revoke()
                del self.grants[token]
                self.pending.pop(token, None)
                for key, (grant, stop) in self.active.items():
                    if grant == token:
                        stop.set()
                return {"revoked": True}
            if op == "status":
                return {"tasks": self._list(identity)}
            if op in ("resume", "stop"):
                job = data["id"]
                status, name, _, _, _ = self._get(identity, job)
                if op == "stop":
                    require(job in self.active, "The task already ended.")
                    self.active[job][1].set()
                    return {"id": job}
                require(name and status in ("failed", "interrupted", "stopped")
                        and job not in self.active, "Only unfinished named agents can resume.")
                return self._queue(token, job)
            if op == "allow-desktop":
                consent, deadline, model, args = self.pending.pop(token, (None, 0, None, None))
                require(consent and consent == data.get("consent") and time.monotonic() < deadline
                        and set(data) == {"op", "grant", "consent"}, "Review this desktop request again.")
                return self._submit(token, identity, "", model, [["desktop", args]], desktop=True)
            if op == "cancel-desktop":
                self.pending.pop(token, None)
                return {"cancelled": True}
            require(op == "run" and set(data) == {"op","grant","model","text"}
                    and isinstance(data["text"],str) and 0 < len(data["text"]) <= 32000
                    and isinstance(data["model"], str) and len(data["model"]) <= 128,
                    "Choose a local model and enter a task.")
            action, args = parse_request(data["text"])
            name, model = "", data["model"]
            if action == "desktop":
                return self._desktop(token, model, args)
            if action == "agent":
                name = args["name"]
                require(isinstance(name, str) and re.fullmatch(r"[\w -]{1,70}", name), "Name the agent.")
                tasks = args.get("steps") or [t.strip() for t in args["task"].split(" && ")]
                require(isinstance(tasks, list) and 1 <= len(tasks) <= 20, "Use 1 to 20 agent steps.")
                steps = [parse_request(t) for t in tasks]
            else:
                steps = [(action, args)]
            require(self.allow_practice or all(a != "rsi" for a, _ in steps),
                    "Open Research to start a fresh RSI job. Folder agents cannot run practice experiments.")
            require(all(a not in ("desktop","agent","models","add_model") for a, _ in steps),
                    "Use a separate explicit request for this action.")
            return self._submit(token, identity, name, model, steps)

    def _work(self):
        while (job := self.jobs.get()) is not None:
            with self.lock:
                token, stop = self.active[job]
                if token not in self.grants or stop.is_set():
                    self._set(job, "stopped", "Folder disconnected or task stopped.")
                    del self.active[job]
                    continue
                identity, folder = self.grants[token]
                _, name, model, raw, index = self._get(identity, job)
                steps = load_json(raw)
                self._set(job, "running", "Starting")
            access = Access(folder, stop)
            def update(detail):
                access.check()
                with self.lock:
                    self._set(job, "running", detail)
            try:
                ask = self.inference.model(model, access.check)
                for i in range(index, len(steps)):
                    action, args = steps[i]
                    require(self.allow_practice or action != "rsi", "Open Research to start a fresh RSI job.")
                    update(action)
                    result = dispatch(action, args, access, ask, update, self.practice)
                    data = canonical(result)
                    if len(data) > 96000:
                        data = canonical({"message": str(result.get("message",""))[:12000], "truncated":True})
                    with self.lock:
                        self.db.execute("UPDATE tasks SET next=?,result=? WHERE id=?",
                                        (i + 1, data.decode(), job))
                with self.lock:
                    self._set(job, "completed", steps[-1][0] if not stop.is_set() else "Finished before cancellation")
            except Exception as exc:
                if isinstance(exc, FileExistsError):
                    message = "Output exists. Choose another path or use edit."
                elif isinstance(exc, FileNotFoundError):
                    message = "File not found. Check the relative path and prerequisites."
                elif isinstance(exc, OSError):
                    message = "Check folder access, local models and the selected file."
                elif isinstance(exc, (KeyError, TypeError, AttributeError)):
                    message = "Check the task and its required parameters."
                else:
                    message = str(exc)[:500]
                with self.lock:
                    self._set(job, "stopped" if stop.is_set() else "failed", message)
            finally:
                with self.lock:
                    self.active.pop(job, None)
