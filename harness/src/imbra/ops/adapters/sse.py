"""Bounded UTF-8 server-sent JSON events with explicit completion semantics."""

import json
import math
import re
from collections.abc import Callable, Iterable, Iterator


def json_object(raw: bytes) -> dict:
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise ValueError("duplicate provider JSON key")
            result[key] = value
        return result

    def constant(_):
        raise ValueError("nonfinite provider JSON number")

    def number(value):
        parsed = float(value)
        if not math.isfinite(parsed):
            raise ValueError("nonfinite provider JSON number")
        return parsed

    value = json.loads(raw.decode("utf-8"), object_pairs_hook=pairs, parse_constant=constant, parse_float=number)
    if not isinstance(value, dict):
        raise ValueError("provider event must contain a JSON object")
    return value


def openai_sse(
    chunks: Iterable[bytes], *, max_bytes: int, max_event_bytes: int, max_events: int, check: Callable[[], None]
) -> Iterator[dict]:
    """Accept CR/LF/CRLF, comments and multi-line data; require [DONE]."""
    buffer, data = b"", []
    total = event_size = events = 0
    if any(type(n) is not int or n < 1 for n in (max_bytes, max_event_bytes, max_events)):
        raise ValueError("SSE limits must be positive integers")
    for chunk in chunks:
        check()
        if not isinstance(chunk, bytes):
            raise ValueError("SSE chunks must be bytes")
        total += len(chunk)
        if total > max_bytes:
            raise ValueError("provider response byte allowance exhausted")
        buffer += chunk
        while True:
            match = re.search(b"[\r\n]", buffer)
            if match is None or match[0] == b"\r" and match.end() == len(buffer):
                break
            line = buffer[: match.start()]
            width = 2 if buffer[match.start() : match.start() + 2] == b"\r\n" else 1
            buffer = buffer[match.start() + width :]
            if len(line) > max_event_bytes:
                raise ValueError("provider SSE line allowance exhausted")
            if not line:
                if data:
                    raw = b"\n".join(data)
                    data, event_size = [], 0
                    if raw == b"[DONE]":
                        return
                    events += 1
                    if events > max_events:
                        raise ValueError("provider event allowance exhausted")
                    yield json_object(raw)
                continue
            if line.startswith(b":"):
                continue
            field, separator, value = line.partition(b":")
            if separator and value.startswith(b" "):
                value = value[1:]
            if field == b"data":
                event_size += len(value) + 1
                if event_size > max_event_bytes:
                    raise ValueError("provider event byte allowance exhausted")
                data.append(value)
        if len(buffer) > max_event_bytes:
            raise ValueError("provider SSE line allowance exhausted")
    # Complete CR-only final framing without accepting an unterminated JSON event.
    if buffer == b"\r" and data == [b"[DONE]"]:
        return
    raise ValueError("provider stream ended before [DONE]")
