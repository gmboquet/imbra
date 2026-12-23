# Imbra Harness

Run a model with a small set of Python tools, keep a record of the result, and verify it offline. Imbra checks each proposed batch against the tools you registered before calling any of them. You can also run typed programs through a host executor or coordinate workers through SQLite.

This is an **alpha** for Python 3.11 and later. The base package uses only the Python standard library. It runs independently of Imbra App, the scientific platform, and any hosted service.

## Run with Imbra App

Imbra App 0.2.1 packages the production workbench with this Python backend, the local task service and the GeoLean module. Install the unified app for chat, local tools, training and verification in one window. The command-line package remains independently usable. The optional [Mixle Agent connection](MIXLE.md) exposes a restricted set of verification tools to a separate MCP client.

## Try it offline

From the source directory, use a fresh environment. The distribution is named `imbra-harness` and provides the `imbra` Python namespace. Keep it separate from other distributions that provide `imbra`.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install .
imbra-harness demo
```

If you have a release wheel, replace the install command with `python -m pip install --no-index ./imbra_harness-0.1.0a8-py3-none-any.whl` from its directory.

The offline provider asks the harness to add 19 and 23, receives the tool result, and prints `42`. It exercises the same session and tool checks as a model run. It uses no model, account, or network. The command also works as `python -m imbra demo`.

## Check a conversation

Open the [standalone Research kit](RSI.md) and type a message. Chat checks supported scientific claims automatically. Try `Convert 36 km/h to m/s`, `What is the mean of 2, 4 and 6?` or `Check 12 × 8 = 95`. Expand **Evidence** to see each test, result, assumption and proof. **Science examples** offers editable questions and studies.

After a Research job, ask `How did our latest RSI experiment do?`, then `What about the interventions?` or `Check the training records for my RSI experiment.` To run fresh collection, training and evaluation, ask `Repeat my RSI experiment from scratch and compare the results`. This takes several minutes. See [Scientific verification](RSI.md#scientific-verification) for coverage and limits.

Ask a local language model to [write a proof or construct a V&V certificate](RSI.md#writing-proofs-and-certificates). Use `Keep trying until you prove (x + y)^2 = x^2 + 2*x*y + y^2` or `Construct a V&V certificate for my latest RSI experiment`. The model receives verifier feedback on rejected drafts. Download the checked files from the reply.

The same journal is available through `imbra-harness chat --store conversations` on macOS and Linux. Supply a question or use `--list`. Use `--require-verified` to fail a workflow when any current reply lacks full verification. The scientific checks need the corresponding installed verifier. Plain model prose stays unverified.

## Train and verify local students

The optional [RSI kit](RSI.md) runs generational collection, supervised fine-tuning and held-out evaluation from a local SmolLM2-135M snapshot. Exact arithmetic, GeoLean proofs and precommitted thresholds govern student export. Run `imbra-harness rsi --help` for the commands. The lightweight base install is unchanged.

## Use your own model

Start a server that implements streaming Chat Completions. Supply the complete endpoint path and the model name served there. To avoid shell history, read a prompt from standard input with `-`.

```sh
printf '%s' 'Use add to sum 149 and 38.' | imbra-harness run - \
  --endpoint http://127.0.0.1:8000/v1/chat/completions \
  --model local-model --allow-add --max-steps 4 --timeout 30
```

The command sends the prompt, registered tool definitions, and subsequent tool results to that endpoint. No tools are enabled by default. `--allow-add` enables only integer addition. The server chooses whether to request it. Use HTTPS for a remote server. To send a bearer token, pass `--key-env MODEL_API_KEY` with the **name** of an existing environment variable. Credentials require HTTPS. The transport ignores proxy environment variables and does not follow redirects or retry requests.

The server must stream one choice as UTF-8 server-sent JSON events with a finish reason and a final `[DONE]`. The client requests usage reports. An endpoint that omits them yields an estimated flag with zero unreported tokens. A positive token budget requires usage reporting.

| Option | Default | What it limits |
| --- | --- | --- |
| `--max-steps` | 8 | Model requests, from 1 to 128. A session also permits at most 32 tool calls. |
| `--max-output-tokens` | 1024 | Output tokens requested from the server per turn. |
| `--token-budget` | 0 | Total reported input and output tokens. Zero disables this check. |
| `--timeout` | 30 | Seconds per HTTP request, including reading the stream. |

The harness checks reported usage after each turn and reduces subsequent output allowances. Input tokens and late usage reports can take a request over budget. Set billing limits at the provider. The transport also limits each request body to 1 MiB and each response to 8 MiB.

## Save and verify a run

```sh
imbra-harness demo --store runs --json > runs-demo.json
digest=$(python -c 'import json; print(json.load(open("runs-demo.json"))["digest"])')
imbra-harness replay "$digest" --store runs
```

With `--store`, the harness writes a content-addressed summary and receipts. Save the digest separately. Replay reads those files, checks their hashes, order, usage, and completed answer, then displays the recorded result. It makes no inference or tool calls. A digest verifies integrity against the value you retained. It does not authenticate the author or establish that the answer is correct.

The summary includes the answer text, status, model and harness versions or names, usage, and receipt references. Provider and tool receipts store hashes in place of raw messages, arguments, and return values. Answers may still repeat sensitive input. Keep the store private. Omitting `--store` leaves no run files.

Use `--json` for a machine-readable summary. Otherwise the answer goes to standard output and the saved digest goes to standard error. Exit codes are 0 for completion, 1 for an unfinished session or provider failure, 2 for invalid input or a rejected record, and 130 for interruption.

## Bind a Python tool

The Python API accepts any adapter implementing `ProviderAdapter`. This example uses a local Chat Completions server. Substitute its real model name before running.

```python
from imbra.harness import Tool, run_agent
from imbra.ops.adapters import HTTPProviderTransport, OpenAIAdapter
from imbra.ops.provider_config import ProviderEndpoint, ProviderKind
from imbra.ops.secrets import InMemorySecretStore
from imbra.runtime.task import ToolSpec


def square(number):
    if type(number) is not int or abs(number) > 1_000_000:
        raise ValueError("expected a small integer")
    return number * number


url = "http://127.0.0.1:8000/v1/chat/completions"
config = ProviderEndpoint("local", ProviderKind.OPENAI, "local-model", url)
adapter = OpenAIAdapter(config, HTTPProviderTransport(url, InMemorySecretStore()))
result = run_agent(
    adapter, config.default_model, "Use square to compute 73 squared.",
    tools=[Tool(ToolSpec("square", ("number",)), square)],
    max_steps=3,
)
print(result.status, result.text)
```

Bind trusted, pure functions only. Imbra validates names, required arguments, call identities, grants and declared effects. Your function validates values and controls its time and memory use. Functions run in the host process without sandboxing. Treat model output as untrusted data. For effectful tools, implement a separate host policy and executor through `ProviderSession`.

## Other interfaces

- `imbra.runtime.ProgramInterpreter` executes closed programs with a supplied capability executor. Its events support deterministic replay.
- `imbra.runtime.SQLiteCoordinator` manages local workers, leases, retries, checkpoints, cancellation, and replay. Run `python examples/local_run.py` from source to see a full work item.
- `imbra-conformance` checks the bundled protocol v1 schemas and fixtures from any working directory. Use `--json` to produce a report or `--verify-report FILE` to check one.
- The `security` extra enables signed delegation with `cryptography`. The base runner has no desktop, shell, filesystem or remote worker tools enabled. A service deployment must supply its own authentication, isolation, and storage policy.

For release checks and the supported scope, see `RELEASE.md` in the source distribution. Imbra Harness is distributed under the MIT License.
