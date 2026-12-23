import { ConnectionError } from "../connections/types.js";
import { GGUF_PUBLISHERS, HubError } from "./model-hub.js";
import { ModelDownloads, ModelSourceError } from "./model-downloads.js";
import { RuntimeError } from "./ollama-runtime.js";

export interface ModelRouteAnswer {
  status: number;
  body: Record<string, unknown>;
}

const answer = (status: number, body: Record<string, unknown>): ModelRouteAnswer => ({ status, body: { schema_version: "1.0.0", ...body } });

export async function modelRoute(
  manager: ModelDownloads,
  method: string,
  path: string,
  query: URLSearchParams,
  readBody: () => Promise<unknown>,
): Promise<ModelRouteAnswer | null> {
  try {
    if (path === "/v1/models/settings" && method === "GET") return answer(200, { settings: await manager.settings() });
    if (path === "/v1/models/settings" && method === "POST") {
      const body = await readBody();
      const folder = body && typeof body === "object" ? (body as Record<string, unknown>)["folder"] : undefined;
      return answer(200, { settings: await manager.setFolder(folder ?? null) });
    }
    if (path === "/v1/models/hub/token" && method === "POST") {
      const body = await readBody();
      const token = body && typeof body === "object" ? (body as Record<string, unknown>)["token"] : undefined;
      return answer(200, { settings: await manager.setHubToken(token ?? null) });
    }
    if (path === "/v1/models/local" && method === "GET") return answer(200, await manager.local());
    if (path === "/v1/models/local/delete" && method === "POST") {
      const body = await readBody();
      return answer(200, await manager.deleteFromMachine(body && typeof body === "object" ? (body as Record<string, unknown>)["model"] : undefined));
    }
    if (path === "/v1/models/ollama" && method === "GET") return answer(200, await manager.ollamaCheck(query.get("name") ?? ""));
    if (path === "/v1/models/hub/search" && method === "GET") {
      const models = await manager.hubSearch(query.get("q") ?? "", query.get("publisher"));
      return answer(200, { models, publishers: GGUF_PUBLISHERS.map((publisher) => publisher.id) });
    }
    if (path === "/v1/models/hub/listing" && method === "GET") return answer(200, { listing: await manager.hubListing(query.get("repo") ?? "") });
    if (path === "/v1/models/found" && method === "GET") return answer(200, await manager.found());
    if (path === "/v1/models/downloads" && method === "GET") return answer(200, { jobs: await manager.jobs() });
    if (path === "/v1/models/downloads" && method === "POST") return answer(202, { job: await manager.start(await readBody()) });
    const one = /^\/v1\/models\/downloads\/(model-job-[0-9a-f-]{36})(\/resume)?$/.exec(path);
    if (one && method === "POST" && one[2]) return answer(202, { job: await manager.resume(one[1]!) });
    if (one && method === "DELETE" && !one[2]) return answer(200, await manager.cancel(one[1]!));
    if (path.startsWith("/v1/models/")) return answer(404, { code: "not_found", message: `no route for ${method} ${path}` });
    return null;
  } catch (error) {
    if (error instanceof ModelSourceError) return answer(error.status, { code: error.code, message: error.message });
    if (error instanceof HubError) return answer(error.status, { code: "hub", message: error.message });
    if (error instanceof RuntimeError) return answer(error.status, { code: "runtime", message: error.message });

    if (error instanceof ConnectionError) return answer(error.status, { code: error.code, message: error.message });
    throw error;
  }
}
