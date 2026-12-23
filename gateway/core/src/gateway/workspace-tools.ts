import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { err, ok, type Tool } from "../tools/types.js";

export type ModelClassName = "frontier" | "mid" | "small";

export interface WorkspaceSettings {
  modelClasses: Record<ModelClassName, string | null> & { choices: string[] };
  pictureReader: { chosen: string | null; now: string | null; choices: string[] };
  providers: Array<{ id: string; baseURL: string | null; defaultModel: string | null; local: boolean; keyEnv: string | null; keyPresent: boolean }>;
  localModels: string[];
  downloads: string;
}

export interface WorkspaceToolHost {
  settings(): Promise<WorkspaceSettings>;

  setModelClass(cls: ModelClassName, binding: string): Promise<void>;
  setPictureReader(value: string | null): Promise<void>;
  addProvider(provider: { id: string; baseURL: string; model: string; apiKeyEnv: string }): Promise<{ keyPresent: boolean }>;

  removeProvider?(id: string): Promise<{ cleared: string[] }>;

  pullLocalModel(name: string, signal?: AbortSignal): Promise<void>;

  readIntoLibrary?(path: string): Promise<void>;

  fetch?: typeof fetch;

  allowLoopback?: boolean;
}

export const DOWNLOAD_CAP_BYTES = 20 * 1024 ** 3;

const CLASSES: readonly ModelClassName[] = ["frontier", "mid", "small"];

function sizeInWords(bytes: number | null): string {
  if (bytes === null) return "size not stated";
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return unit === 0 ? `${bytes} bytes` : `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

const STAYS_LOCAL = "Not downloaded: this conversation must stay on this machine, and a download comes from the internet.";

const LOOKS_LIKE_KEY = /\b(sk-[A-Za-z0-9]{8,}|[A-Za-z0-9_-]{32,})\b/;

function text(input: Record<string, unknown>, name: string): string {
  const value = input[name];
  return typeof value === "string" ? value.trim() : "";
}

function isRemote(settings: WorkspaceSettings, binding: string): boolean {
  const provider = settings.providers.find((p) => binding.startsWith(`${p.id}:`));
  return provider !== undefined && !provider.local;
}

export function createWorkspaceTools(host: WorkspaceToolHost, options: { mustStayLocal?: boolean } = {}): Tool[] {
  const read: Tool = {
    name: "workspace_settings",
    description:
      "Read this workspace's settings: which model plays each part (frontier, mid, small), which model reads " +
      "pictures, the configured model providers (never their keys) and the local models. Read it before " +
      "proposing a change with change_setting or add_model, and name choices exactly as it lists them.",
    parameters: { type: "object", properties: {} },
    deterministic: false,
    async run() {
      const settings = await host.settings();
      return ok(JSON.stringify(settings, null, 2));
    },
  };

  const change: Tool = {
    name: "change_setting",
    description:
      "Propose a change to a workspace setting; the person approves or refuses it before it applies. " +
      "`setting` is `model_class` (with `class`: frontier, mid or small, and `value` one of the model " +
      "choices workspace_settings lists) or `picture_reader` (with `value` one of its choices, or " +
      "\"automatic\" for the machine's own choice). Say why in `reason`.",
    parameters: {
      type: "object",
      properties: {
        setting: { type: "string", enum: ["model_class", "picture_reader"] },
        class: { type: "string", enum: [...CLASSES] },
        value: { type: "string", description: "provider:model as workspace_settings lists it, or \"automatic\"" },
        reason: { type: "string" },
      },
      required: ["setting", "value"],
    },
    mutating: true,
    async run(input, ctx) {
      const setting = text(input, "setting");
      const value = text(input, "value");
      const reason = text(input, "reason");
      const settings = await host.settings();
      if (setting === "model_class") {
        const cls = text(input, "class") as ModelClassName;
        if (!CLASSES.includes(cls)) return err("Name the class: frontier, mid or small.");
        if (!settings.modelClasses.choices.includes(value)) {
          return err(`${value || "(nothing)"} is not a model this class can be bound to. Choices: ${settings.modelClasses.choices.join(", ")}.`);
        }
        const was = settings.modelClasses[cls];
        if (was === value) return ok(`The ${cls} class is already ${value}; nothing to change.`);
        const remote = isRemote(settings, value);
        const granted = await ctx.approve({
          tool: "change_setting",
          summary: `Bind the ${cls} class to ${value}${was ? ` (now ${was})` : ""}${remote ? "; work for it will go to that remote service" : ""}`,
          ...(reason ? { detail: reason } : {}),
          effects: remote ? ["write", "external"] : ["write"],
        });
        if (!granted) return err(`Not changed: the person did not approve binding the ${cls} class to ${value}.`);
        await host.setModelClass(cls, value);
        return ok(`The ${cls} class is now ${value}.`);
      }
      if (setting === "picture_reader") {
        const wanted = value.toLowerCase() === "automatic" ? null : value;
        if (wanted !== null && !settings.pictureReader.choices.includes(wanted)) {
          return err(`${value || "(nothing)"} cannot read pictures here. Choices: automatic, ${settings.pictureReader.choices.join(", ")}.`);
        }
        if (wanted === settings.pictureReader.chosen) return ok("Pictures are already read that way; nothing to change.");
        const remote = wanted !== null && isRemote(settings, wanted);
        const granted = await ctx.approve({
          tool: "change_setting",
          summary: `Read pictures with ${wanted ?? "the machine's own choice"}${settings.pictureReader.now ? ` (now ${settings.pictureReader.now})` : ""}${remote ? "; every picture added will be sent to that remote service" : ""}`,
          ...(reason ? { detail: reason } : {}),
          effects: remote ? ["write", "external"] : ["write"],
        });
        if (!granted) return err("Not changed: the person did not approve the picture reader.");
        await host.setPictureReader(wanted);
        return ok(`Pictures are now read with ${wanted ?? "the machine's own choice"}.`);
      }
      return err("`setting` is model_class or picture_reader.");
    },
  };

  const add: Tool = {
    name: "add_model",
    description:
      "Propose adding a model; the person approves or refuses it first. `kind: \"local\"` downloads `name` " +
      "(an Ollama model such as qwen3-vl:8b) into this machine's runtime. `kind: \"remote\"` adds an " +
      "OpenAI-compatible provider: `provider_id`, `base_url`, the model `name`, and `api_key_env`, the NAME " +
      "of the environment variable holding its key. Never pass a key itself.",
    parameters: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["local", "remote"] },
        name: { type: "string" },
        provider_id: { type: "string" },
        base_url: { type: "string" },
        api_key_env: { type: "string" },
        reason: { type: "string" },
      },
      required: ["kind", "name"],
    },
    mutating: true,
    async run(input, ctx) {
      const kind = text(input, "kind");
      const name = text(input, "name");
      const reason = text(input, "reason");
      if (Object.values(input).some((value) => typeof value === "string" && LOOKS_LIKE_KEY.test(value))) {
        return err("That looks like a key. Keys are never passed to this tool: name the environment variable that holds it in api_key_env.");
      }
      const settings = await host.settings();
      if (kind === "local") {
        if (options.mustStayLocal) return err(STAYS_LOCAL);
        if (!/^[a-z0-9][a-z0-9._/-]{0,80}(:[A-Za-z0-9._-]{1,40})?$/.test(name)) return err(`${name || "(nothing)"} is not a model name the local runtime takes.`);
        if (settings.localModels.some((model) => model === name || model === `${name}:latest`)) return ok(`${name} is already on this machine.`);

        const granted = await ctx.approve({
          tool: "add_model",
          summary: `Download the local model ${name} (size unknown until approved) from the Ollama library into this machine's runtime`,
          ...(reason ? { detail: reason } : {}),
          effects: ["external", "write"],
        });
        if (!granted) return err(`Not downloaded: the person did not approve pulling ${name}.`);
        try {
          await host.pullLocalModel(name, ctx.signal);
        } catch (error) {

          if (ctx.signal?.aborted) throw error;
          return err(`Not downloaded: ${error instanceof Error ? error.message : String(error)}`);
        }
        return ok(`${name} is on this machine now and is listed in Resources.`);
      }
      if (kind === "remote") {
        const id = text(input, "provider_id").toLowerCase();
        const baseURL = text(input, "base_url").replace(/\/+$/, "");
        const keyEnv = text(input, "api_key_env");
        if (!/^[a-z][a-z0-9-]{1,30}$/.test(id)) return err("provider_id is a short lower-case name, such as qwen.");
        if (settings.providers.some((provider) => provider.id === id)) {
          return err(`${id} is already configured; the models it serves are listed from its own model list. Use change_setting to use one.`);
        }
        let url: URL;
        try { url = new URL(baseURL); } catch { return err(`${baseURL || "(nothing)"} is not a URL.`); }
        if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return err("base_url is an https address with no credentials or query in it.");
        if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(keyEnv)) return err("api_key_env is the NAME of an environment variable, such as QWEN_API_KEY.");
        if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,120}$/.test(name)) return err(`${name || "(nothing)"} is not a model name.`);
        const granted = await ctx.approve({
          tool: "add_model",
          summary: `Add the provider ${id} at ${url.host} with the model ${name}, using the key in ${keyEnv}; messages sent to it leave this machine`,
          ...(reason ? { detail: reason } : {}),
          effects: ["write", "external"],
        });
        if (!granted) return err(`Not added: the person did not approve the provider ${id}.`);
        const added = await host.addProvider({ id, baseURL, model: name, apiKeyEnv: keyEnv });
        return ok(`${id} is configured with ${name}.` + (added.keyPresent
          ? " Its other models are listed within the hour."
          : ` ${keyEnv} is not set where the daemon runs, so it cannot be used until it is.`));
      }
      return err("`kind` is local or remote.");
    },
  };

  const remove: Tool = {
    name: "remove_model",
    description:
      "Propose removing a remote provider from this machine's configuration; the person approves or refuses it " +
      "first. Name it by `provider_id`, as workspace_settings lists it. Model classes, the default and the picture " +
      "reader that used it go back to the machine's own choice.",
    parameters: {
      type: "object",
      properties: { provider_id: { type: "string" }, reason: { type: "string" } },
      required: ["provider_id"],
    },
    mutating: true,
    async run(input, ctx) {
      if (!host.removeProvider) return err("Providers cannot be removed from here.");
      const id = text(input, "provider_id").toLowerCase();
      const reason = text(input, "reason");
      const provider = (await host.settings()).providers.find((each) => each.id === id);
      if (!provider) return err(`${id || "(nothing)"} is not a configured provider; workspace_settings lists them.`);
      if (provider.local) return err(`${id} runs on this machine; it is removed in Resources, not from a chat.`);
      const granted = await ctx.approve({
        tool: "remove_model",
        summary: `Remove the provider ${id}${provider.defaultModel ? ` (${provider.defaultModel})` : ""} from this machine's configuration`,
        ...(reason ? { detail: reason } : {}),
        effects: ["write"],
      });
      if (!granted) return err(`Not removed: the person did not approve removing ${id}.`);
      const removed = await host.removeProvider(id);
      return ok(`${id} is no longer configured.` + (removed.cleared.length > 0
        ? ` What used it (${removed.cleared.join(", ")}) is back to the machine's own choice.`
        : ""));
    },
  };

  const download: Tool = {
    name: "download_data",
    description:
      "Propose downloading a file (a dataset, paper or table) from an http(s) URL into this workspace's " +
      "downloads folder; the person sees its size and where it goes, and approves or refuses it first. " +
      "With `add_to_library` (the default) it is then read into the Library so it can be searched and cited.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string" },
        name: { type: "string", description: "A file name to save it as; defaults to the URL's." },
        add_to_library: { type: "boolean" },
        reason: { type: "string" },
      },
      required: ["url"],
    },
    mutating: true,
    async run(input, ctx) {
      if (options.mustStayLocal) return err(STAYS_LOCAL);
      const fetcher = host.fetch ?? fetch;
      const settings = await host.settings();
      let url: URL;
      try { url = new URL(text(input, "url")); } catch { return err("That is not a URL."); }
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return err("Only http and https addresses, with no credentials in them.");
      const hostName = url.hostname.replace(/^\[|\]$/g, "");
      if (!host.allowLoopback && (/^(localhost|127\.|0\.0\.0\.0|::1$|169\.254\.)/.test(hostName) || hostName === "::1")) {
        return err("Nothing is downloaded from this machine's own addresses.");
      }
      const asked = text(input, "name");
      const fromUrl = decodeURIComponent(basename(url.pathname)) || "download";
      const file = (asked || fromUrl).replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 120) || "download";
      const addToLibrary = input["add_to_library"] !== false && host.readIntoLibrary !== undefined;

      let target = join(settings.downloads, file);
      for (let n = 2; await stat(target).then(() => true, () => false); n += 1) {
        const ext = extname(file);
        target = join(settings.downloads, `${file.slice(0, file.length - ext.length)} (${n})${ext}`);
      }
      const reason = text(input, "reason");
      const granted = await ctx.approve({
        tool: "download_data",
        summary: `Download ${url.host}${url.pathname} (size unknown until approved) to ${target}${addToLibrary ? ", then read it into the Library" : ""}`,
        ...(reason ? { detail: reason } : {}),
        effects: ["external", "write"],
      });
      if (!granted) return err(`Not downloaded: the person did not approve fetching ${url.host}${url.pathname}.`);
      await mkdir(settings.downloads, { recursive: true });
      const partial = `${target}.part`;
      try {
        const response = await fetcher(url, { redirect: "follow", ...(ctx.signal ? { signal: ctx.signal } : {}) });
        if (!response.ok || !response.body) return err(`${url.host} answered ${response.status}; nothing was saved.`);
        const length = Number(response.headers.get("content-length"));
        if (Number.isFinite(length) && length > DOWNLOAD_CAP_BYTES) {
          await response.body.cancel().catch(() => undefined);
          return err(`${sizeInWords(length)} is more than the ${sizeInWords(DOWNLOAD_CAP_BYTES)} a download from the chat may be; nothing was saved. Fetch it by hand.`);
        }
        let received = 0;
        const counted = Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>);
        counted.on("data", (chunk: Buffer) => {
          received += chunk.length;
          if (received > DOWNLOAD_CAP_BYTES) counted.destroy(new Error(`it grew past ${sizeInWords(DOWNLOAD_CAP_BYTES)}`));
        });
        await pipeline(counted, createWriteStream(partial));
        await rename(partial, target);
        const said = `Saved ${basename(target)} (${sizeInWords(received)}) to ${target}.`;
        if (!addToLibrary) return ok(said);
        await host.readIntoLibrary!(target);
        return ok(`${said} It is being read into the Library; Processing shows how far it has got.`);
      } catch (error) {
        await rm(partial, { force: true }).catch(() => undefined);
        return err(`The download stopped: ${(error as Error).message}. Nothing was kept.`);
      }
    },
  };

  return [read, change, add, remove, download];
}

export const WORKSPACE_TOOL_NAMES = ["workspace_settings", "change_setting", "add_model", "download_data"] as const;
