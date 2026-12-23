"""Direct, bounded HTTP transport for Chat Completions streaming endpoints."""

from __future__ import annotations

import http.client
import json
import math
import queue
import socket
import threading
import time
from collections.abc import Iterator, Mapping
from contextlib import closing, suppress
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit

from imbra.ops.adapters.sse import openai_sse
from imbra.ops.provider_config import _endpoint
from imbra.ops.secrets import SecretHandle, SecretStore


@dataclass(frozen=True)
class HTTPProviderTransport:
    """Send one POST to the configured URL. No proxies, redirects or retries."""

    endpoint: str
    secrets: SecretStore = field(repr=False)
    credential: SecretHandle | None = field(default=None, kw_only=True)

    def __post_init__(self) -> None:
        endpoint = self.endpoint
        _endpoint(endpoint)
        parts = urlsplit(endpoint)
        host = parts.hostname or ""
        authority = f"[{host}]" if ":" in host else host
        if parts.port is not None:
            authority += f":{parts.port}"
        if (
            not parts.path
            or parts.path.startswith("//")
            or parts.port == 0
            or any(ch in endpoint for ch in "?#\\")
            or parts.netloc.lower() != authority
            or not endpoint.isascii()
            or any(not 33 <= ord(ch) <= 126 for ch in endpoint)
        ):
            raise ValueError("provide an exact endpoint URL without credentials, query or fragment")
        if self.credential is not None and parts.scheme != "https":
            raise ValueError("provider credentials require HTTPS")

    def stream(
        self,
        endpoint: str,
        payload: Mapping[str, Any],
        *,
        credential: SecretHandle | None,
        timeout_seconds: float,
    ) -> Iterator[dict]:
        if endpoint != self.endpoint or credential != self.credential:
            raise PermissionError("request does not match the configured endpoint and credential")
        if (
            type(timeout_seconds) not in (int, float)
            or not math.isfinite(timeout_seconds)
            or not 0 < timeout_seconds <= 3600
        ):
            raise ValueError("timeout must be in (0, 3600] seconds")
        deadline = time.monotonic() + timeout_seconds
        body = json.dumps(dict(payload), ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
        if len(body) > 1024 * 1024:
            raise ValueError("provider request exceeds 1 MiB")
        headers = {"Content-Type": "application/json", "Accept": "text/event-stream", "Accept-Encoding": "identity"}
        if credential is not None:
            with self.secrets.resolve(credential) as lease:
                token = lease.reveal()
                if not 1 <= len(token) <= 4096 or any(not 33 <= byte <= 126 for byte in token):
                    raise ValueError("invalid provider credential encoding")
                headers["Authorization"] = "Bearer " + token.decode("ascii")
                del token

        # A socket timeout alone can be reset by a peer trickling one byte at a time.
        # Keep the caller's deadline independent of DNS, TLS and response framing.
        events: queue.SimpleQueue[dict | Exception | None] = queue.SimpleQueue()
        cancelled = threading.Event()
        connection_socket = None

        def check() -> None:
            if cancelled.is_set() or time.monotonic() >= deadline:
                raise TimeoutError("provider request deadline exceeded")

        def receive() -> None:
            nonlocal connection_socket
            try:
                parts = urlsplit(endpoint)
                connection = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
                with closing(connection(parts.hostname, parts.port, timeout=timeout_seconds)) as client:
                    check()
                    client.connect()
                    connection_socket = client.sock
                    check()
                    client.request("POST", parts.path, body, headers)
                    headers.clear()
                    with client.getresponse() as response:
                        if response.status != 200:
                            events.put(
                                {"error": {"status": response.status, "message": "Provider HTTP request failed."}}
                            )
                            return
                        if (
                            response.headers.get_content_type() != "text/event-stream"
                            or response.getheader("Content-Encoding", "identity") != "identity"
                        ):
                            raise ValueError("unsupported provider response")
                        chunks = iter(lambda: response.read1(8192), b"")
                        for event in openai_sse(
                            chunks, max_bytes=8 * 1024 * 1024, max_event_bytes=256 * 1024, max_events=65536, check=check
                        ):
                            if "error" in event:
                                events.put({"error": {"message": "Provider reported a stream error."}})
                                return
                            events.put(event)
            except TimeoutError:
                events.put(TimeoutError("provider request deadline exceeded"))
            except (ValueError, RecursionError):
                events.put(ValueError("invalid, oversized or incomplete provider stream"))
            except Exception:
                # Never forward exception strings carrying response bytes or credentials.
                events.put(OSError("provider connection failed"))
            finally:
                events.put(None)

        threading.Thread(target=receive, daemon=True).start()
        try:
            while True:
                check()
                try:
                    item = events.get(timeout=max(0, deadline - time.monotonic()))
                except queue.Empty:
                    raise TimeoutError("provider request deadline exceeded") from None
                if item is None:
                    return
                if isinstance(item, Exception):
                    raise item
                yield item
        finally:
            cancelled.set()
            if connection_socket is not None:
                with suppress(OSError):
                    connection_socket.shutdown(socket.SHUT_RDWR)
