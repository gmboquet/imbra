import { mountImbraApp } from "./app.js";
import { localPort, discoverLocal } from "./local-session.js";
import { HttpGateway } from "./http-gateway.js";

const configuration = document.querySelector<HTMLMetaElement>('meta[name="imbra-gateway"]');
if (!configuration?.content) {
  throw new Error("Production client requires an imbra-gateway meta value.");
}

const root = document.querySelector<HTMLElement>("#imbra-app");
if (!root) throw new Error("Application root is missing.");
const model = document.querySelector<HTMLMetaElement>('meta[name="imbra-local-text"]')?.content;
const local = await discoverLocal(root, configuration.content, model);
const port = !local && location.protocol === "http:" && ["127.0.0.1", "localhost"].includes(location.hostname) && configuration.content === "http://127.0.0.1:8732/" ? localPort() : null;
if (port) root.dataset["gatewayPort"] = port;
const gateway = new HttpGateway({
  localText: local,
  baseURL: port ? `http://127.0.0.1:${port}/` : configuration.content,
  // Credentials for a configured gateway must never follow a port change.
  accessToken: async () => local || (port && port !== "8732") ? null : sessionStorage.getItem("imbra.access_token"),
});
await mountImbraApp({ root, gateway });
