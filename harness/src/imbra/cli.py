"""Command line for the standalone Imbra harness."""

from __future__ import annotations

import argparse
import os
import sys
from collections.abc import Sequence
from pathlib import Path

from imbra import __version__
from imbra.harness import AgentRun, Tool, replay_run, run_agent
from imbra.language import canonical, canonical_json, semantic_hash
from imbra.ops import ArtifactStore
from imbra.ops.adapters.http_transport import HTTPProviderTransport
from imbra.ops.adapters.openai import OpenAIAdapter
from imbra.ops.provider_config import ProviderEndpoint, ProviderKind
from imbra.ops.secrets import InMemorySecretStore
from imbra.runtime.provider_protocol import (
    MessageRole,
    ProviderEvent,
    ProviderEventKind,
    ProviderRequest,
    StopReason,
    ToolResultBlock,
    UsageReceipt,
)
from imbra.runtime.provider_session import SessionStatus
from imbra.runtime.task import ToolCall, ToolSpec


def _add(left: int, right: int) -> int:
    if type(left) is not int or type(right) is not int or abs(left + right) > canonical.MAX_SAFE_INTEGER:
        raise ValueError("add requires two safe integers with a safe integer sum")
    return left + right


ADD = Tool(ToolSpec("add", ("left", "right")), _add)


class _Demo:
    """Two deterministic turns using the same session and tool path as a live run."""

    provider_id = "offline"

    def stream(self, request: ProviderRequest) -> tuple[ProviderEvent, ...]:
        message = request.messages[-1]
        if message.role == MessageRole.USER:
            call = ToolCall("add", {"left": 19, "right": 23}, call_id="addition")
            payload = ProviderEvent(request.request_id, 1, ProviderEventKind.TOOL_CALL, tool_call=call)
            stop = StopReason.TOOL_USE
        else:
            block = message.content[0]
            if not isinstance(block, ToolResultBlock) or block.call_id != "addition":
                raise ValueError("expected the arithmetic tool result")
            payload = ProviderEvent(request.request_id, 1, ProviderEventKind.TEXT_DELTA, text=block.projection)
            stop = StopReason.END
        return (
            payload,
            ProviderEvent(
                request.request_id,
                2,
                ProviderEventKind.USAGE,
                usage=UsageReceipt(tool_calls=int(stop == StopReason.TOOL_USE)),
            ),
            ProviderEvent(request.request_id, 3, ProviderEventKind.STOP, stop_reason=stop),
        )


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="imbra-harness", description=__doc__)
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    commands = parser.add_subparsers(required=True, dest="command")
    from imbra.rsi import chat_cli, cli

    cli.register(commands)
    chat_cli.register(commands)
    demo = commands.add_parser("demo", help="run the offline arithmetic example")
    run = commands.add_parser("run", help="send a prompt to a streaming Chat Completions endpoint")
    run.add_argument("prompt", help="user prompt, or - to read standard input")
    run.add_argument("--model", required=True)
    run.add_argument("--endpoint", required=True, help="full HTTPS or loopback HTTP URL, including the path")
    run.add_argument(
        "--key-env", metavar="NAME", help="read a bearer token from this environment variable (HTTPS only)"
    )
    run.add_argument("--allow-add", action="store_true", help="allow the pure integer add(left, right) tool")
    run.add_argument("--max-steps", type=int, default=8, help="maximum model requests (default 8)")
    run.add_argument("--max-output-tokens", type=int, default=1024, help="per request (default 1024)")
    run.add_argument("--token-budget", type=int, default=0, help="total reported input and output tokens (0 disables)")
    run.add_argument("--timeout", type=float, default=30, help="seconds per HTTP request (default 30)")
    replay = commands.add_parser("replay", help="verify and display a local record without rerunning actions")
    replay.add_argument("digest", help="SHA-256 printed by the original run")
    for command in (demo, run, replay):
        command.add_argument("--json", action="store_true", help="emit the run summary as JSON")
        command.add_argument("--store", type=Path, required=command is replay, help="directory for local run records")
    return parser


def _remote(args: argparse.Namespace, store: ArtifactStore | None) -> AgentRun:
    if not 0 < args.timeout <= 3600:
        raise ValueError("timeout must be in (0, 3600] seconds")
    secrets = InMemorySecretStore()
    key = None
    if args.key_env is not None:
        value = os.environ.get(args.key_env)
        if not value:
            raise ValueError("the requested credential environment variable is missing or empty")
        key = secrets.put("provider", value.encode())
    try:
        config = ProviderEndpoint(
            "openai-compatible:" + semantic_hash(args.endpoint),
            ProviderKind.OPENAI,
            args.model,
            args.endpoint,
            credential=key,
            request_timeout_seconds=args.timeout,
            max_output_tokens=args.max_output_tokens,
        )
        transport = HTTPProviderTransport(args.endpoint, secrets, credential=key)
        prompt = sys.stdin.read(1_000_001) if args.prompt == "-" else args.prompt
        return run_agent(
            OpenAIAdapter(config, transport),
            args.model,
            prompt,
            tools=(ADD,) if args.allow_add else (),
            max_steps=args.max_steps,
            max_output_tokens=args.max_output_tokens,
            timeout_seconds=args.timeout,
            token_budget=args.token_budget,
            store=store,
        )
    finally:
        if key is not None:
            secrets.delete(key)


def _terminal(text: str) -> str:
    return "".join(c if c in "\n\t" or c.isprintable() else ascii(c)[1:-1] for c in text)


def main(argv: Sequence[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        if args.command in ("chat", "science"):
            from imbra.rsi.chat_cli import dispatch

            return dispatch(args, _terminal)
        if args.command == "rsi":
            from imbra.rsi.cli import dispatch

            return dispatch(args)
        if args.command == "replay" and not args.store.is_dir():
            raise ValueError("the specified run store does not exist")
        store = ArtifactStore(args.store) if args.store is not None else None
        if args.command == "demo":
            result = run_agent(_Demo(), "arithmetic-v1", "Add 19 and 23.", tools=(ADD,), store=store)
        elif args.command == "replay":
            result = replay_run(store, args.digest)
        else:
            result = _remote(args, store)
        if args.json:
            print(canonical_json({"digest": result.digest, "run": result}))
        else:
            if result.status == SessionStatus.COMPLETED:
                print(_terminal(result.text) if sys.stdout.isatty() else result.text)
            else:
                detail = f" ({result.error_code.value})" if result.error_code else ""
                print(f"Session ended with {result.status.value}{detail}.", file=sys.stderr)
            if store is not None:
                print(f"Run SHA-256 {result.digest}", file=sys.stderr)
        return 0 if result.status == SessionStatus.COMPLETED else 1
    except (ValueError, OSError, TypeError) as error:
        print(f"imbra-harness: {_terminal(str(error))}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        return 130
