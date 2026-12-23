"""Text-only drafts from a model already installed in the local Ollama service."""

from __future__ import annotations

import http.client
import json
import re
import time

from imbra.runtime.provider_protocol import (
    MessageRole,
    ProviderEvent,
    ProviderEventKind,
    ProviderRequest,
    StopReason,
    TextBlock,
    UsageReceipt,
)

from .sources import loads

_PART = r"[A-Za-z0-9][A-Za-z0-9_.-]{0,95}"
_MODEL = re.compile(rf"(?:{_PART}/){{0,2}}{_PART}(?::{_PART})?")
_REMOTE = re.compile(r"(?:^|[:/_.-])(?:cloud|remote)(?:$|[:/_.-])", re.I)


def _local(item):
    return isinstance(item, dict) and not any(key in item for key in ("remote_host", "remote_model", "remote", "cloud"))


def _call(path, deadline, limit, payload=None):
    """No configurable URL, redirects, credentials or automatic downloads."""
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise ValueError("Local writer timed out.")
    connection = http.client.HTTPConnection("127.0.0.1", 11434, timeout=remaining)
    try:
        if payload is None:
            connection.request("GET", path)
        else:
            connection.request("POST", path, payload, {"Content-Type": "application/json"})
        response = connection.getresponse()
        if response.status != 200:
            raise ValueError("Local writer request failed.")
        raw = response.read(limit + 1)
        if time.monotonic() > deadline or len(raw) > limit:
            raise ValueError("Local writer exceeded a request limit.")
        result = loads(raw.decode("utf-8"))
        if not _local(result) or "error" in result:
            raise ValueError("Expected a local writer response.")
        return result
    except (OSError, http.client.HTTPException) as exc:
        raise ValueError("Local writer unavailable. Check the local Ollama service.") from exc
    finally:
        connection.close()


class LocalWriter:
    provider_id = "local-writer"

    def __init__(self, model: str):
        if (
            not isinstance(model, str)
            or not _MODEL.fullmatch(model)
            or _REMOTE.search(model)
            or model.lower().endswith(":local")
        ):
            raise ValueError("Use the name of an installed local Ollama model.")
        self.name = model

    @classmethod
    def available(cls):
        """Show only installed local tags which this writer can use without a download."""
        entries = _call("/api/tags", time.monotonic() + 3, 1 << 20).get("models")
        if not isinstance(entries, list):
            raise ValueError("Invalid local model list.")
        names = []
        for item in entries:
            if not _local(item) or item.get("name") != item.get("model", item.get("name")):
                continue
            try:
                names.append(cls(item.get("name")).name)
            except ValueError:
                continue
        return sorted(set(names))

    def _installed(self, deadline):
        entries = _call("/api/tags", min(deadline, time.monotonic() + 5), 1 << 20).get("models")
        if not isinstance(entries, list):
            raise ValueError("Invalid local model list.")
        names = (self.name,) if ":" in self.name else (self.name, self.name + ":latest")
        matches = [m for m in entries if isinstance(m, dict) and m.get("name") in names]
        if (
            len(matches) != 1
            or not _local(matches[0])
            or matches[0].get("model", matches[0]["name"]) != matches[0]["name"]
        ):
            raise ValueError("Select one installed local model. Remote models are unavailable.")
        return matches[0]["name"]

    def supports_vision(self):
        deadline = time.monotonic() + 5
        model = self._installed(deadline)
        reply = _call("/api/show", deadline, 8 << 20, json.dumps({"model": model}).encode())
        return "vision" in (reply.get("capabilities") or [])

    def describe_png(self, prompt, image):
        """One local, explicitly authorized computer-control observation. No tools or history."""
        import base64

        if not isinstance(prompt, str) or not 1 <= len(prompt.encode()) <= 65536 or not isinstance(image, str):
            raise ValueError("Expected a computer-control prompt and PNG.")
        if len(image) > (8 << 20) or not base64.b64decode(image, validate=True).startswith(b"\x89PNG\r\n\x1a\n"):
            raise ValueError("Invalid computer-control image.")
        if not self.supports_vision():
            raise ValueError("The selected model does not support vision.")
        message, _ = self._chat(prompt, 512, time.monotonic() + 120, images=[image])
        return message

    def stream(self, request: ProviderRequest):
        if (
            request.provider_id != self.provider_id
            or request.model != self.name
            or request.tools
            or request.context_artifacts
            or len(request.messages) != 1
            or request.messages[0].role != MessageRole.USER
            or len(request.messages[0].content) != 1
            or not isinstance(request.messages[0].content[0], TextBlock)
        ):
            raise ValueError("The writer accepts only a single text prompt for the selected model.")
        prompt = request.messages[0].content[0].text
        if not prompt.strip() or len(prompt.encode()) > 65536:
            raise ValueError("Supply a nonempty writer prompt up to 64 KiB.")
        deadline = time.monotonic() + min(request.deadline_seconds, 120)
        answer, usage = self._chat(prompt, min(request.max_output_tokens, 1200), deadline)
        key = request.request_id
        return (
            ProviderEvent(key, 1, ProviderEventKind.TEXT_DELTA, text=answer),
            ProviderEvent(key, 2, ProviderEventKind.USAGE, usage=usage),
            ProviderEvent(key, 3, ProviderEventKind.STOP, stop_reason=StopReason.END),
        )

    def _chat(self, prompt, limit, deadline, **content):
        model = self._installed(deadline)
        payload = json.dumps(
            {
                "model": model,
                "messages": [{"role": "user", "content": prompt, **content}],
                "stream": False,
                "think": False,
                "options": {"temperature": 0.15, "num_predict": limit},
            },
            ensure_ascii=False,
        ).encode()
        result = _call("/api/chat", deadline, 128 << 10, payload)
        message = result.get("message")
        if (
            result.get("model") != model
            or result.get("done") is not True
            or result.get("done_reason") != "stop"
            or not isinstance(message, dict)
            or message.get("role") != "assistant"
            or result.get("tool_calls")
            or message.get("tool_calls")
            or not isinstance(message.get("content"), str)
            or not message["content"].strip()
            or len(message["content"].encode()) > 32768
        ):
            raise ValueError("The local writer did not return one complete text answer.")
        usage = UsageReceipt(input_tokens=result.get("prompt_eval_count"), output_tokens=result.get("eval_count"))
        if not 1 <= usage.output_tokens <= limit:
            raise ValueError("Invalid local writer output token count.")
        return message["content"], usage
