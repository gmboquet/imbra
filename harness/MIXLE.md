# Use Imbra Harness from Mixle Agent

Mixle Agent can call three read-only tools in the same Python environment used by Imbra Research. The optional server communicates over standard input and output using MCP 2024-11-05. It opens no network listener and needs no MCP package, model, or API key.

## Connect a workspace

1. Install Imbra App 0.2.1 or the [RSI kit](RSI.md) with Lean 4.24.0. Choose an existing, trusted launcher `runs` directory owned by your account with mode `0700`. Only include runs whose aggregate results you are willing to share with the model used by Mixle.
2. The app installer generates `mixle-connection.json` in the app data directory, normally `~/Imbra-Experiments/Imbra`. Merge its `imbra` entry into the workspace’s `.mixle-agent.json`. Preserve any other server entries you need. For the standalone kit, use the example below with the absolute paths to its interpreter and selected directory. Mixle launches the process directly, so shell variables and `~` are not expanded.

```json
{
  "mcpServers": {
    "imbra": {
      "command": "/absolute/path/to/kit/.venv/bin/python",
      "args": ["-I", "-B", "-m", "imbra.rsi.mcp", "--runs", "/absolute/path/to/kit/runs"],
      "timeoutMs": 180000,
      "stopOnCancel": true
    }
  }
}
```

3. If Lean is outside its standard toolchain directory, set `IMBRA_LEAN` in the launcher environment to the absolute path of the compiler. Run `mixle-agent mcp` from the configured workspace to check discovery.

Mixle treats every MCP call as an external action and asks for approval. A session with `mustStayLocal` skips all MCP servers, including this one. In that case, use the [Imbra CLI](RSI.md) directly. The local server has no control over which model Mixle sends results to.

## Check evidence

| Tool in Mixle | Arguments | Result |
| --- | --- | --- |
| `imbra__list_runs` | `{}` | Up to 20 distinct manifest digests and study names, in descending launcher folder order. Each digest matches its saved launcher receipt. No replay takes place. |
| `imbra__verify_run` | `digest` containing the full lowercase SHA-256 value | Rechecks the frozen evidence, numerical receipts and GeoLean proof. Returns the number of rows verified, aggregate held-out metrics, policy mode and export eligibility. |
| `imbra__check_arithmetic` | `{"expression":"1/2 + 0.25 = 3/4"}` | Reports `verified` and the applicable checker statuses for one comparison of up to 384 characters. A false comparison returns `verified: false`. |

Try asking Mixle “List the Imbra runs. Replay the first one and report each student’s paired gain, whether export is eligible and any failed limits.”

Compare the digest against an independently retained copy when provenance matters. A local receipt alone cannot authenticate the origin of a run. A successful replay can still return `eligible: false` in audit mode or when a threshold fails. Missing evidence or unavailable checkers produce a tool error. The server accepts no paths from tools and cannot train, export, read chat history, or execute user commands. Remove the server entry and restart the client to disconnect it.
