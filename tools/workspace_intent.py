"""Parse one explicit user request. Never interpret a model's reply as a command."""

import re
import shlex

from rsi_capture import load_json
from workspace_computer import APPLICATIONS


EXAMPLES = {
    "read": "notes.txt", "write": "notes.txt Hello", "append": "notes.txt More text",
    "edit": "notes.txt Correct spelling", "list": "results",
    "rsi": "cases.jsonl", "train": "pairs.jsonl model.json",
    "sft": "pairs.jsonl SmolLM2-135M tuned.json", "predict": "tuned.json What is the label?",
    "export": "capture traces.jsonl", "agent": "scout Run saved RSI",
    "add_model": "local-model:latest", "models": "", "call": "Count these words", "wrap": "local-model:latest",
    "computer": "page.html Click Start", "desktop": "TextEdit Type \"test\"",
    "ingest": "notes.txt", "search": "sensor data", "graph": "Sensor | records | temperature",
    "create_tool": "counter word_count", "register_tool": "counter",
    "use_tool": "counter @notes.txt", "list_tools": "",
}
TOKEN = r'''"[^"]+"|'[^']+'|[^\s"']+'''
FILE = r'''(?:"[^"]+\.[a-z0-9]{1,12}"|'[^']+\.[a-z0-9]{1,12}'|[\w./-]+\.[a-z0-9]{1,12})'''
NAME = r"[a-z][a-z0-9_-]{0,47}"
MODEL = r"[\w./-]+(?::[\w.-]+)?"


def _strip_quotes(value):
    if len(value) >= 2 and value[0] in ('"', "'") and value[-1] == value[0]:
        return value[1:-1]
    return value


def _fields(**kwargs):
    return {k: _strip_quotes(v) for k, v in kwargs.items() if v}


def _example(action):
    return ValueError(f"Try /{action} {EXAMPLES[action]}".rstrip())


def _desktop(text, app="TextEdit"):
    for identifier, label in APPLICATIONS.items():
        if app.casefold() in {identifier.casefold(), label.casefold()} and text:
            return {"application": identifier, "task": text}
    raise _example("desktop")


def _tool(name, instruction):
    if re.fullmatch(r"word_count|count (?:the )?words|word count", instruction, re.I):
        return {"name": name, "operation": "word_count"}
    if re.fullmatch(r"csv_stats|(?:calculate |compute )?csv (?:statistics|stats)|summari[sz]e csv", instruction, re.I):
        return {"name": name, "operation": "csv_stats"}
    return {"name": name, "prompt": instruction}


def _graph(text):
    if not text:
        return {}
    fields = [f.strip() for f in text.split("|")]
    if len(fields) != 3 or not all(fields):
        raise _example("graph")
    return dict(zip(("subject", "relation", "object"), fields))


def _slash(action, text):
    if text.startswith("{"):
        try:
            payload = load_json(text)
        except (ValueError, RecursionError):
            raise ValueError(f"Check the JSON object after /{action}.") from None
        if not isinstance(payload, dict):
            raise _example(action)
        # An unrecognized experiment argument must never start a default run.
        if action == "rsi" and (set(payload) - {"path", "study", "output"}
                                or ("path" in payload and payload.get("study", "files") != "files")
                                or (payload.get("study") == "files" and "path" not in payload)
                                or not all(isinstance(v, str) and v.strip() for v in payload.values())):
            raise _example(action)
        if action == "agent":
            if set(payload) == {"name", "steps"}:
                steps = payload["steps"]
                if isinstance(steps, list) and steps and all(isinstance(t, str) and t.strip() for t in steps):
                    return payload
            elif set(payload) == {"name", "task"} and isinstance(payload["task"], str) and payload["task"].strip():
                return payload
            raise _example(action)
        return payload

    if action == "call" and text:
        return {"input": text}
    if action == "graph":
        return _graph(text)
    if action == "search" and text:
        return {"query": _strip_quotes(text)}
    if action == "desktop" and text:
        app, _, task = text.partition(" ")
        if app.lower().startswith("com.") or app.lower() in (s.lower() for s in APPLICATIONS.values()):
            return _desktop(task.strip(), app)
        return _desktop(text)
    if action in {"read", "write", "append", "edit", "predict", "agent", "computer", "create_tool", "use_tool"}:
        options = {}
        if action == "computer" and text.startswith("--agent-s "):
            text = text[10:].lstrip()
            options["engine"] = "agent-s"
        match = re.fullmatch(rf"({TOKEN})(?:\s+(.+))?", text, re.S)
        if not match:
            raise _example(action)
        name, rest = _strip_quotes(match[1]), match[2]
        if action == "read":
            return _fields(path=name, question=rest)
        if not rest:
            raise _example(action)
        if action == "create_tool":
            return _tool(name, rest)
        if action == "use_tool":
            if rest.startswith("@"):
                return _fields(name=name, path=rest[1:])
            return {"name": name, "input": _strip_quotes(rest)}
        if action == "agent":
            return {"name": name, "task": rest}
        if action == "predict":
            return {"model": name, "prompt": rest}
        if action == "computer":
            return {"path": name, "task": rest, **options}
        return {"path": name, "prompt" if action == "edit" else "text": rest}

    try:
        fields = shlex.split(text)
    except ValueError:
        raise _example(action) from None
    if any(not field for field in fields):
        raise _example(action)
    if action == "ingest" and fields:
        return {"path": fields[0]} if len(fields) == 1 else {"paths": fields}
    if action == "register_tool" and len(fields) == 1:
        return {"path" if fields[0].lower().endswith(".json") else "name": fields[0]}
    if action == "rsi" and len(fields) <= 2:
        if fields and fields[0].lower() in {"saved", "sensor", "synthetic"}:
            return {**({"study": "saved"} if fields[0].lower() == "saved" else {}),
                    **dict(zip(["output"], fields[1:]))}
        return dict(zip(("path", "output"), fields))
    if action == "export":
        practice = "--practice" in fields
        if practice:
            fields.remove("--practice")
        if len(fields) <= 2 and not any(f.startswith("--") for f in fields):
            return dict(zip(("path", "output"), fields), practice=practice)
    positional = {
        "train": ("path", "output"), "sft": ("path", "model", "output"), "list": ("path",),
        "add_model": ("model",), "wrap": ("model",), "models": (), "list_tools": (),
    }
    if action in positional and len(fields) <= len(positional[action]) and (fields or action != "add_model"):
        return dict(zip(positional[action], fields))
    raise _example(action)


def _natural(line):
    def match(pattern):
        return re.fullmatch(pattern, line, re.I)

    if m := match(rf"read (?:the file )?({FILE}) and (write|save|generate) (.+) (?:to|as|in|into) ({FILE})"):
        return "write", _fields(path=m[4], source=m[1], prompt=f"{m[2]} {m[3]}")
    if m := match(rf"read (?:the file )?({FILE})(?:(?: and |: )(.+))?"):
        return "read", _fields(path=m[1], question=m[2])
    if m := match(rf"summari[sz]e ({FILE})(?: (?:to|into|in|as) ({FILE}))?"):
        if m[2]:
            return "write", _fields(path=m[2], source=m[1], prompt="Summarize this file.")
        return "read", _fields(path=m[1], question="Summarize this file.")
    if m := match(rf"(?:write|generate|create) (?:a |an )?(.+?) (?:of|from|based on) ({FILE}) (?:to|into|in|as) ({FILE})"):
        return "write", _fields(path=m[3], source=m[2], prompt=f"Write a {m[1]} using this file.")
    if m := match(rf"(?:create|write|save) (?:the file |a file named |a file called |to )?({FILE})(?: with | containing |: )(.+)"):
        return "write", _fields(path=m[1], text=m[2])
    if m := match(rf"(write|save|append|generate) (.+) (?:to|into|in|as) (?:the file )?({FILE})"):
        if m[1].lower() == "generate" or (m[1].lower() == "write" and
                re.match(r"(?:a|an|the) (?:short |brief )?(?:summary|report|poem|story|description|essay)\b", m[2], re.I)):
            return "write", _fields(path=m[3], prompt=m[1] + " " + m[2])
        return "append" if m[1].lower() == "append" else "write", _fields(path=m[3], text=m[2])
    if m := match(rf"append (?:to )?({FILE})(?: |: )(.+)"):
        return "append", _fields(path=m[1], text=m[2])
    if m := match(rf"(?:edit|rewrite|update) ({FILE})(?: to |: )(.+)"):
        return "edit", _fields(path=m[1], prompt=m[2])
    if m := match(rf"(?:show|list) (?:my |all |the )?files(?: in (?:(?:the |my )?approved folder|this folder|({TOKEN})))?"):
        return "list", _fields(path=m[1])

    if m := match(rf"(?:run|start|launch|do) (?:the |an? |our |my )?(?:(saved|synthetic|sensor) )?rsi"
                  rf"(?: experiments?| study| jobs?)?(?: (?:on|using|from|with) ({FILE}))?"
                  rf"(?: in (?:this|(?:my|the) approved) folder| (?:to|into|in) ({TOKEN}))?"):
        if m[1] and m[2]:
            raise _example("rsi")
        return "rsi", _fields(study="saved" if (m[1] or "").lower() == "saved" else None, path=m[2], output=m[3])
    if m := match(rf"train(?: (?:a |the |my )?(?:local )?model)?(?: (?:on|using|from) ({FILE}))?(?: (?:to|as) ({FILE}))?"):
        if not m[1] and not re.search(r"\bmodel\b", line, re.I):
            raise _example("train")
        return "train", _fields(path=m[1], output=m[2])
    if m := match(rf"(?:(?:run |do |start |perform )?(?:sft|supervised fine[- ]?tuning)|fine[- ]?tune)"
                  rf"(?: (?:a |the )?model)?(?: (?:on|using|from) ({FILE}))?(?: with ({MODEL}))?(?: (?:to|as) ({FILE}))?"):
        return "sft", _fields(path=m[1], model=m[2], output=m[3])
    if m := match(rf"(?:fine[- ]?tune|(?:do |run |perform )?sft (?:on|for)) ({MODEL}) (?:on|with|using) ({FILE})(?: (?:to|as) ({FILE}))?"):
        return "sft", _fields(model=m[1], path=m[2], output=m[3])
    if m := match(rf"predict (?:with|using) ({FILE})(?:: | for | )(.+)"):
        return "predict", _fields(model=m[1], prompt=m[2])
    if m := match(rf"export (?:the |my )?(?:(training|practice|rsi) )?traces?(?: from ({TOKEN}))?(?: (?:to|into|as) ({FILE}))?"):
        return "export", dict(_fields(path=m[2], output=m[3]), practice=(m[1] or "").lower() == "practice")
    if m := match(rf"(?:create|make) (?:a |an )?(?:new |durable )?agent (?:called |named )?({NAME})(?: to |: | for )(.+)"):
        return "agent", {"name": m[1], "task": m[2]}
    if m := match(rf"(?:add|register) (?:a |the |my )?(?:installed |local )?model ({MODEL})"):
        return "add_model", {"model": m[1]}
    if m := match(r"(?:list|show) (?:my |the |all )?(?:(?:local|available|installed|registered) )?(models|tools)"):
        return "models" if m[1].lower() == "models" else "list_tools", {}
    if m := match(rf"wrap (?:the |my |this )?(?:(?:current|local) )?model(?: ({MODEL}))?(?: (?:for|with) tool calling)?"):
        return "wrap", _fields(model=m[1])

    if m := match(rf"wrap ({MODEL}) (?:for|with) tool calling"):
        return "wrap", {"model": m[1]}
    if m := match(r"(?:choose|select) a (?:registered )?tool (?:to|for) (.+)"):
        return "call", {"input": m[1]}

    if m := match(rf"(?:add|index|ingest) (?:the file )?({FILE}) (?:to|in|into) (?:my |the |its |your )?knowledge (?:store|base)"):
        return "ingest", _fields(path=m[1])
    if m := match(rf"(?:add|index|ingest) (?:the files )?(.+) (?:to|in|into) (?:my |the |its |your )?knowledge (?:store|base)"):
        paths = re.split(r", *(?:and )?| and ", m[1], flags=re.I)
        if paths and all(re.fullmatch(FILE, x, re.I) for x in paths):
            return "ingest", {"paths": [_strip_quotes(path) for path in paths]}
    if m := match(rf"(?:ingest|index) ({FILE})"):
        return "ingest", _fields(path=m[1])
    if m := match(r"(?:search|query) (?:my |the )?knowledge(?: store| base)? (?:for )?(.+)"):
        return "search", _fields(query=m[1])
    if m := match(r"(?:update|refresh|rebuild|build) (?:my |the )?knowledge graph(?:(?: with |: )(.+))?"):
        return "graph", _graph(m[1] or "")
    if m := match(rf"(?:create|make) (?:a |the )?(?:new |custom |local )?tool (?:called |named )?({NAME})(?: to |: | that )(.+)"):
        return "create_tool", _tool(m[1], m[2])
    if m := match(rf"register (?:the |my )?(?:custom |local )?tool (?:from )?({NAME}|{FILE})"):
        return "register_tool", _slash("register_tool", m[1])
    if m := match(rf"(?:run|use|call) (?:the |my )?(?:custom |local )?tool ({NAME})(?: on | with |: )(.+)"):
        if re.fullmatch(FILE, m[2], re.I):
            return "use_tool", _fields(name=m[1], path=m[2])
        return "use_tool", _fields(name=m[1], input=m[2])

    if m := match(rf"(?:control|operate|open|(?:use|run) (agent[- ]s|computer control) (?:on|with)) ({FILE})(?: to | and |: )(.+)"):
        if not _strip_quotes(m[2]).lower().endswith(".html"):
            raise _example("computer")
        return "computer", _fields(path=m[2], task=m[3], engine="agent-s" if m[1] and m[1].lower().startswith("agent") else None)
    if m := match(rf"use (agent[- ]s|computer control) to (.+) on ({FILE})"):
        if _strip_quotes(m[3]).lower().endswith(".html"):
            return "computer", _fields(path=m[3], task=m[2], engine="agent-s" if m[1].lower().startswith("agent") else None)
    if m := match(r"control my desktop(?: in ([\w.]+))?(?: to |: )(.+)"):
        return "desktop", _desktop(m[2], m[1] or "TextEdit")
    raise ValueError("Choose one workspace action. Try /list, /read notes.txt or /rsi.")


def parse(text: str) -> tuple[str, dict]:
    """Recognize a full command, preserving case and punctuation in slash arguments."""
    if not isinstance(text, str) or not text.strip() or "\0" in text:
        raise ValueError("Enter one workspace command, such as /list.")
    text = text.strip()
    if m := re.fullmatch(r"/([a-z_-]+)(?:\s+(.+))?", text, re.I | re.S):
        action = m[1].lower().replace("-", "_")
        if action not in EXAMPLES:
            raise ValueError("Unknown workspace command. Try /list or /rsi.")
        return action, _slash(action, m[2] or "")
    if len(text) > 4096 or len(text.splitlines()) != 1:
        raise ValueError("Enter one short request or use a slash command with JSON arguments.")
    line = re.sub(r"^(?:(?:please|can you|would you|could you|i want you to)\s+)+", "", text, flags=re.I)
    return _natural(line.rstrip(".?").strip())
