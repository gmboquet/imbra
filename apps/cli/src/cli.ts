import type {
  ApprovalDecision,
  ApprovalState,
  Authority,
  CommandEnvelope,
  JsonObject,
} from "@imbra/client-contracts";
import type { DeviceAuthenticator } from "./auth.js";
import type { CLIClient } from "./client.js";
import { renderApproval, renderArtifact, renderEventPage, renderJSON, renderResult } from "./render.js";

export interface CLIIO {
  stdout(value: string): void;
  stderr(value: string): void;
  isTTY: boolean;
}

export interface CLIDependencies {
  client: CLIClient;
  authenticator?: DeviceAuthenticator;
  io: CLIIO;
  now?: () => Date;
  randomID?: () => string;
}

export class CLIUsageError extends Error {}

const usage: Record<string, string[]> = {
  login: [], logout: [], whoami: [], result: ["--problem"], artifact: ["--id", "--sha256"],
  status: ["--cursor"], approvals: [],
  submit: ["--scope", "--problem", "--objective", "--revision", "--allow-unsupported", "--local"],
  cancel: ["--scope", "--target", "--revision"],
  approve: ["--scope", "--id", "--state", "--reason", "--explicit-headless-approval"],
};

const options = (command: string | undefined, args: string[]) => {
  if (!command || !Object.hasOwn(usage, command)) throw new CLIUsageError("Unknown command. Use --help.");
  const parsed = new Map<string, string | true>();
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index]!;
    if ((key !== "--json" && !usage[command]!.includes(key)) || parsed.has(key)) {
      throw new CLIUsageError("Unknown or duplicate option. Use --help.");
    }
    if (["--json", "--explicit-headless-approval", "--allow-unsupported", "--local"].includes(key)) {
      parsed.set(key, true);
    } else {
      const value = args[++index];
      if (!value?.trim() || value.startsWith("--")) throw new CLIUsageError(`${key} requires a value`);
      parsed.set(key, value);
    }
  }
  return parsed;
};

const required = (values: Map<string, string | true>, name: string): string => {
  const value = values.get(name);
  if (typeof value !== "string" || !value.trim()) {
    throw new CLIUsageError(`${name} is required`);
  }
  return value;
};

const emptyAuthority = (): Authority => ({
  principals: [],
  readable_scopes: [],
  writable_scopes: [],
  allowed_effects: ["pure"],
  approvals: [],
});

export async function runCLI(argv: string[], dependencies: CLIDependencies): Promise<number> {
  const [command, ...rest] = argv;
  const now = dependencies.now ?? (() => new Date());
  const randomID = dependencies.randomID ?? (() => crypto.randomUUID());
  const print = (value: string) => dependencies.io.stdout(value);
  try {
    const values = options(command, rest);
    if (command === "login" && dependencies.authenticator) {
      await dependencies.authenticator.login((authorization) => {
        print(`Open ${authorization.verification_uri} and enter ${authorization.user_code}`);
      });
      print("Login complete.");
      return 0;
    }
    if (command === "logout" && dependencies.authenticator) {
      await dependencies.authenticator.logout();
      print("Logged out.");
      return 0;
    }
    if (command === "login" || command === "logout") {
      throw new CLIUsageError("Use pair for HTTPS. Unset IMBRA_GATEWAY_TOKEN to disconnect.");
    }
    if (command === "approvals") {
      const approvals = await dependencies.client.approvals();
      print(values.has("--json") ? renderJSON(approvals as unknown as JsonObject)
        : approvals.map(item => renderApproval(item)).join("\n\n") || "No pending approvals.");
      return 0;
    }
    if (command === "whoami") {
      const session = await dependencies.client.session();
      // The workbench contains administrative extensions unrelated to identity.
      const identity = { ...session, extensions: {} };
      print(values.has("--json") ? renderJSON(identity as unknown as JsonObject) : session.principal_id);
      return 0;
    }
    if (command === "status") {
      const page = await dependencies.client.events(
        typeof values.get("--cursor") === "string" ? values.get("--cursor") as string : null,
      );
      print(values.has("--json") ? renderJSON(page as unknown as JsonObject) : renderEventPage(page));
      return 0;
    }
    if (command === "result") {
      const result = await dependencies.client.result(values.get("--problem") as string | undefined);
      print(values.has("--json") ? renderJSON(result as unknown as JsonObject) : renderResult(result));
      return result.status === "satisfied" ? 0 : result.status === "partial" ? 2 : 3;
    }
    if (command === "artifact") {
      const digest = values.get("--sha256") as string | undefined;
      if (digest && !/^[a-f0-9]{64}$/.test(digest)) throw new CLIUsageError("--sha256 must be 64 lowercase hex digits");
      const artifact = await dependencies.client.artifact(required(values, "--id"), digest);
      print(values.has("--json")
        ? renderJSON(artifact as unknown as JsonObject)
        : renderArtifact(artifact));
      return 0;
    }

    const session = await dependencies.client.session();
    const scope = required(values, "--scope");
    const canWrite = session.authority.writable_scopes.includes(scope);
    if (command === "approve") {
      if (!dependencies.io.isTTY && !values.has("--explicit-headless-approval")) {
        throw new CLIUsageError(
          "headless approval requires --explicit-headless-approval",
        );
      }
      const state = required(values, "--state") as ApprovalState;
      if (state !== "approved" && state !== "denied") {
        throw new CLIUsageError("--state must be approved or denied");
      }
      const id = required(values, "--id");
      // A paired reader can have explicit decision rights without general write access.
      const canDecide = session.authority.readable_scopes.includes(scope) &&
        session.authority.approvals.some(value => value === id || value === "*");
      if (!canWrite && !canDecide) throw new CLIUsageError("Session cannot decide this approval.");
      const request = (await dependencies.client.approvals()).find(item => item.approval_id === id);
      if (!request) throw new CLIUsageError("Approval is no longer pending.");
      const grant = request.requested_authority;
      const expiry = Date.parse(request.expires_at);
      if (state === "approved" && (!(expiry > now().getTime()) ||
          grant.principals.length !== 1 || grant.principals[0] !== session.principal_id ||
          grant.approvals.some(value => value !== id) ||
          grant.writable_scopes.some(value => value !== scope) ||
          grant.readable_scopes.some(value => !session.authority.readable_scopes.includes(value)))) {
        throw new CLIUsageError("Approval expired or exceeds the selected authority.");
      }
      const decision: ApprovalDecision = {
        schema_version: "1.0.0",
        decision_id: `decision-${randomID()}`,
        approval_id: id,
        principal_id: session.principal_id,
        state,
        decided_at: now().toISOString(),
        effective_authority: state === "denied" ? emptyAuthority() : grant,
        reason: typeof values.get("--reason") === "string" ? values.get("--reason") as string : null,
      };
      print(renderJSON(await dependencies.client.approval(decision)));
      return 0;
    }
    if (command !== "submit" && command !== "cancel") throw new CLIUsageError("Unknown command.");
    if (!canWrite) throw new CLIUsageError(`session cannot write ${scope}`);
    const issuedAt = now();
    const commandID = `command-${randomID()}`;
    // Stopping a run requires an explicit payload ID. An omitted ID can stop every run.
    const commandType = command === "submit" ? "problem.submit" : "run.stop";
    const payload: JsonObject = command === "submit"
      ? {
          objective: required(values, "--objective"),
          ...(values.has("--local") ? { must_stay_local: true } : {}),
          acceptance: { requires_evidence: !values.has("--allow-unsupported") },
        }
      : { run_id: required(values, "--target"), reason: "user_requested" };
    const envelope: CommandEnvelope = {
      schema_version: "1.0.0",
      command_id: commandID,
      client_request_id: `cli-${randomID()}`,
      idempotency_key: `${commandType}:${commandID}`,
      command_type: commandType,
      target_id: command === "submit" ? required(values, "--problem") : required(values, "--target"),
      scope,
      payload,
      authority: session.authority,
      issued_at: issuedAt.toISOString(),
      deadline: new Date(issuedAt.getTime() + 60_000).toISOString(),
      expected_revision:
        typeof values.get("--revision") === "string"
          ? parseRevision(values.get("--revision") as string)
          : null,
      extensions: { "imbra.app:surface": "cli" },
    };
    const receipt = await dependencies.client.command(envelope);
    print(values.has("--json") ? renderJSON(receipt as unknown as JsonObject) : `${receipt.state} r${receipt.revision}`);
    return ["accepted", "applied"].includes(receipt.state) ? 0 : 1;
  } catch (error) {
    dependencies.io.stderr(error instanceof Error ? error.message : String(error));
    return error instanceof CLIUsageError ? 64 : 1;
  }
}

const parseRevision = (raw: string): number => {
  const value = Number(raw);
  if (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(value) || value < 0) {
    throw new CLIUsageError("--revision must be a non-negative safe integer");
  }
  return value;
};
