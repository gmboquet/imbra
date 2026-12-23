"""Exercise an installed Imbra release through its browser launcher without a model or browser."""

import argparse
import http.client
import json
import os
import re
import select
import signal
import subprocess
import sys
import tempfile
from contextlib import contextmanager
from pathlib import Path


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


@contextmanager
def launch(package, root, workspace):
    # Let the real launcher find its installed interpreter, but no user models,
    # caches, preferences or conversations. Both package layouts ship this command.
    base = "Library/Application Support" if sys.platform == "darwin" else ".local/share"
    runtime = Path(base) / "Imbra/0.2.1/.venv"
    installed = Path.home() / runtime
    check((installed / "bin/python").is_file(), "Run this release's install.py first.")
    home = root / "home"
    (home / runtime).parent.mkdir(parents=True)
    (home / runtime).symlink_to(installed, target_is_directory=True)
    env = {
        "PATH": os.defpath,
        "HOME": str(home),
        "IMBRA_HOME": str(root / "data"),
        "TMPDIR": str(root),
        "HF_HUB_OFFLINE": "1",
    }
    command = [package / "Open in Browser.command", "--no-browser", "--workspace", workspace]
    with subprocess.Popen(command, cwd=root, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE) as proc:
        try:
            check(select.select([proc.stdout], [], [], 60)[0], "Timed out waiting for the launcher.")
            ready = re.fullmatch(rb"IMBRA_READY http://127\.0\.0\.1:([0-9]+)/", proc.stdout.readline().strip())
            check(ready, "The launcher did not announce its loopback address.")
            yield int(ready[1])
        finally:
            if proc.poll() is None:
                proc.send_signal(signal.SIGINT)
                try:
                    proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
                    raise
        check(proc.returncode == 0, "The launcher did not shut down cleanly.")


def smoke(port, workspace):
    origin = f"http://127.0.0.1:{port}"
    session = ""

    def request(path, client=None, body=None, expected=200):
        headers = {"Origin": origin}
        if client:
            headers["X-Imbra-Client"] = client
        if body is not None:
            headers.update({"Content-Type": "application/json", "X-Imbra-Session": session})
            body = json.dumps(body).encode()
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=15)
        try:
            conn.request("GET" if body is None else "POST", path, body, headers)
            response = conn.getresponse()
            check(response.status == expected, f"{path} returned HTTP {response.status}, expected {expected}.")
            if path == "/verified/":
                policy = response.getheader("Content-Security-Policy", "")
                check("frame-ancestors 'self'" in policy, "Verified chat cannot embed in its own workbench.")
            data = response.read()
            if client:
                return json.loads(data) if data else None
            return data.decode()
        finally:
            conn.close()

    page = request("/")
    check(
        'name="imbra-harness" content="local"' in page and 'data-imbra-entry="production"' in page,
        "The production workbench did not select the local harness.",
    )
    check(
        "imbra-gateway" not in page and "/verified/connect.js" not in page, "Unexpected gateway or chat redirect."
    )
    for path, marker in (
        ("/dist/src/boot.js", "./unified.js"),
        ("/dist/src/unified.js", "/verified/"),
        ("/unified.css", "#verified-chat"),
        ("/verified/", 'id="message"'),
        ("/verified/chat.js", "imbraTask"),
    ):
        check(marker in request(path), f"Missing unified workbench content at {path}.")

    chat = "/__imbra/chat"
    tasks = "/__imbra/rsi/workspace"
    local = request("/__imbra/local", "local")
    session = local["session"]
    state = request(chat, "verified")
    jobs = request("/__imbra/rsi/jobs", "rsi")
    check(session and session == state["session"] == jobs["session"], "Session mismatch between panels.")
    check(not local["model"] and not jobs["jobs"] and not state["threads"], "Expected an empty private session.")
    check(state["studies"] and state["science"], "The scientific catalog is missing.")

    sent = request(chat, "verified", {"op": "send", "id": "", "head": "", "text": "What is 19 + 23?"})
    thread = sent["thread"]
    (turn,) = thread["turns"]
    (claim,) = turn["claims"]
    equation = "19 + 23 = 42"
    check(turn["text"] == claim["expression"] == equation, "Wrong arithmetic claim.")
    check(
        "theorem arithmeticClaim" in claim["proof"] and not claim.get("receipt"),
        "Expected a Lean proof candidate without an external certificate.",
    )
    lean = turn["checks"]["lean"]
    check(
        lean in {"passed", "unavailable"}
        and turn["checks"] == {"lean": lean, "validation": "unchecked"}
        and claim["lean"] == lean
        and turn["verdict"] == ("verified" if lean == "passed" else "unchecked"),
        "Arithmetic verification must reflect the installed checkers.",
    )
    reopened = request(chat, "verified", {"op": "open", "id": thread["id"]})
    check(
        reopened["thread"]["head"] == thread["head"] and reopened["thread"]["turns"] == [turn],
        "Saved verification evidence changed on reopen.",
    )

    grant = request(tasks, "rsi", {"op": "grant"})
    check(grant["folder"] == workspace.name, "Unexpected workspace folder.")
    token = grant["grant"]
    status = {"op": "status", "grant": token}
    check(request(tasks, "rsi", status)["tasks"] == [], "Unexpected existing tasks.")
    request(tasks, "rsi", {"op": "run", "grant": token, "model": "", "text": "/rsi"}, expected=422)
    check(request(tasks, "rsi", {"op": "revoke", "grant": token})["revoked"], "Folder access was not revoked.")
    request(tasks, "rsi", status, expected=422)
    check(not any(workspace.iterdir()), "Unexpected file in the approved workspace.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="imbra-smoke-") as tmp:
        root = Path(tmp).resolve()
        workspace = root / "approved"
        workspace.mkdir(mode=0o700)
        with launch(args.package.resolve(strict=True), root, workspace) as port:
            smoke(port, workspace)
    print("Imbra smoke test passed for the workbench, verified chat, RSI and folder access.")


if __name__ == "__main__":
    main()
