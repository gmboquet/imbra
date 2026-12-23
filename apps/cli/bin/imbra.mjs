#!/usr/bin/env node
import { runCLI, CLIUsageError } from "../dist/src/cli.js";
import { HttpCLIClient } from "../dist/src/client.js";

const help = `Usage: imbra COMMAND [options]

  whoami                                Show session identity
  status [--cursor CURSOR]               Read an event page
  submit --scope S --problem ID --objective TEXT [--revision N] [--local]
  result [--problem ID]                 Read the current result
  artifact --id ID [--sha256 DIGEST]    Read and optionally check an artifact
  cancel --scope S --target RUN [--revision N]
  approvals                             List pending requests
  approve --scope S --id ID --state approved|denied [--reason TEXT]
  pairing-offer [--allow-observations]  Create a code on the gateway machine
  pair --label NAME                     Read a code from stdin, emit a token to a pipe

Use --json for machine-readable output, for example whoami --json for scopes.
Headless decisions require --explicit-headless-approval.
IMBRA_GATEWAY defaults to http://127.0.0.1:8732
Use IMBRA_GATEWAY_TOKEN only with an explicit HTTPS gateway.`;

const terminal = value => value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "�");
const io = {
  isTTY: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  stdout: value => console.log(terminal(value)),
  stderr: value => console.error(terminal(value)),
};

async function main(args) {
  if (!args.length || (args.length === 1 && ["--help", "-h", "help"].includes(args[0]))) {
    io.stdout(help);
    return 0;
  }
  const baseURL = process.env.IMBRA_GATEWAY ?? "http://127.0.0.1:8732";
  const token = process.env.IMBRA_GATEWAY_TOKEN;
  if (token && !/^https:\/\//i.test(baseURL)) {
    throw new CLIUsageError("Unset IMBRA_GATEWAY_TOKEN for anonymous HTTP loopback.");
  }
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    throw new CLIUsageError("Enable TLS certificate verification before connecting.");
  }
  const client = new HttpCLIClient({ baseURL, token: async () => token || null });
  if (args[0] === "pairing-offer") {
    const allow = args.length === 2 && args[1] === "--allow-observations";
    if (!allow && args.length !== 1) throw new CLIUsageError("Usage: imbra pairing-offer [--allow-observations]");
    io.stdout(JSON.stringify(await client.pairingOffer(allow)));
    return 0;
  }
  if (args[0] === "pair") {
    if (args.length !== 3 || args[1] !== "--label" || !args[2].trim() ||
        process.stdin.isTTY || process.stdout.isTTY) {
      throw new CLIUsageError("Pipe a pairing code to imbra pair --label NAME and capture the token in a secret store.");
    }
    let code = "";
    for await (const chunk of process.stdin) {
      code += chunk;
      if (code.length > 256) throw new CLIUsageError("Pairing code too long.");
    }
    process.stdout.write(await client.pair(code.trim(), args[2]) + "\n");
    return 0;
  }
  return runCLI(args, { client, io });
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  io.stderr(error.message);
  process.exitCode = error instanceof CLIUsageError ? 64 : 1;
}
