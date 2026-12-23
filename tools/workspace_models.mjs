/** Local model catalog and completion bridge. Only the launching host has the session key. */
import { lstatSync, readdirSync, readFileSync, renameSync, writeFileSync, realpathSync } from "node:fs";
import { join, dirname } from "node:path";

function regular(path, limit) {
  const info = lstatSync(path);
  return info.isFile() && info.size <= limit && realpathSync(path) === path;
}

export function discoverModels(blobs) {
  const library = join(dirname(blobs), "manifests/registry.ollama.ai/library");
  const entries = new Map();
  const names = dir => {
    try { return readdirSync(dir).filter(n => /^[a-z0-9][a-z0-9._-]{0,50}$/.test(n)); }
    catch { return []; }
  };
  for (const family of names(library)) {
    if (family.includes("embed")) continue;
    for (const tag of names(join(library, family))) {
      try {
        const manifest = join(library, family, tag);
        if (!regular(manifest, 65536)) continue;
        const data = JSON.parse(readFileSync(manifest, "utf8"));
        const layer = kind => {
          const ref = data.layers.find(l => l.mediaType === "application/vnd.ollama.image." + kind);
          if (!ref || !/^sha256:[0-9a-f]{64}$/.test(ref.digest)) return;
          const path = join(blobs, ref.digest.replace(":", "-"));
          if (regular(path, 40 * 2 ** 30) && lstatSync(path).size === ref.size) return path;
        };
        const weights = layer("model");
        if (!weights) continue;
        const projector = layer("projector");
        if (family.includes("-vl") && !projector) continue;
        const id = family + ":" + tag;
        const provider = "offline-" + id.replaceAll(/[^a-z0-9]/g, "-");
        entries.set(id, {id, provider, label:id, weights, projector, context:8192});
      } catch { /* Skip incomplete installations. */ }
    }
  }
  return entries;
}

export function modelBridge({base, blobs, candidates, models, engines, startModel, key}) {
  const path = join(base, "installed-models.json");
  const saved = new Set();
  const catalog = discoverModels(blobs);
  try {
    if (regular(path, 4096)) {
      for (const id of JSON.parse(readFileSync(path, "utf8"))) {
        const item = catalog.get(id);
        if (item && !models.some(m => m.id === id) && saved.size < 10) {
          saved.add(id);
          models.push({id, label: item.label});
        }
      }
    }
  } catch { /* The first launch has no saved choices. */ }
  const enabled = id => models.some(m => m.id === id);
  let queue = Promise.resolve();
  function load(id, add = false) {
    const work = queue.then(async () => {
      if (!enabled(id) && !add) throw Error("Add the installed model first.");
      if (engines.has(id)) return;
      const entry = catalog.get(id);
      if (!entry || (!enabled(id) && saved.size >= 10)) throw Error("Choose an installed chat model.");
      await startModel(entry);
      if (!enabled(id)) {
        writeFileSync(path + ".new", JSON.stringify([...saved, id]), {mode:0o600,flag:"wx"});
        renameSync(path + ".new", path);
        saved.add(id);
        models.push({id, label: entry.label});
      }
      if (!candidates.some(m => m.id === id)) candidates.push(entry);
    });
    queue = work.catch(() => {});
    return work;
  }
  const list = () => Array.from(new Set([...models.map(m => m.id), ...catalog.keys()]), id =>
    ({id, enabled: enabled(id), vision: !!catalog.get(id)?.projector}));
  async function complete({model, prompt, choices, image}) {
    if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 36000) throw Error("Shorten the task.");
    if (image && !catalog.get(model)?.projector) throw Error("Select a local vision model.");
    if (choices && (!Array.isArray(choices) || !choices.length || choices.length > 80 ||
        choices.some(c => typeof c !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(c)))) throw Error("Invalid tool choices.");
    const {endpoint, secret} = engines.get(model);
    const content = image ? [{type:"text",text:prompt},
      {type:"image_url",image_url:{url:"data:image/png;base64," + image}}] : prompt;
    const grammar = choices ? "root ::= " + choices.map(c => JSON.stringify(c)).join(" | ") : undefined;
    const response = await fetch(endpoint + "/v1/chat/completions", {
      method:"POST", signal:AbortSignal.timeout(150000),
      headers:{Authorization:"Bearer " + secret, "Content-Type":"application/json"},
      body:JSON.stringify({model, stream:false, temperature:0, grammar, max_tokens:choices ? 48 : 1100,
        chat_template_kwargs:{enable_thinking:false}, cache_prompt:false, messages:[{role:"user",content}]}),
    });
    if (!response.ok) throw Error("Local inference failed. Check model context and image support.");
    const message = (await response.json()).choices?.[0];
    const answer = message?.message?.content?.trim();
    if (!answer || message.finish_reason === "length" || choices && !choices.includes(answer))
      throw Error("The model did not finish a valid response.");
    return {answer};
  }
  async function handle(req, res) {
    const send = (status, data) => res.writeHead(status, {"Content-Type":"application/json","Cache-Control":"no-store"})
      .end(JSON.stringify(data));
    if (!key || req.headers.origin || req.headers.authorization !== "Bearer " + key ||
        req.headers["content-type"] !== "application/json" || req.method !== "POST")
      return send(403, {message:"Local workspace service only."});
    try {
      const chunks = [];
      let n = 0;
      for await (const chunk of req) {
        if ((n += chunk.length) > 12 * 1024 * 1024) return send(413, {message:"Request too large."});
        chunks.push(chunk);
      }
      const data = JSON.parse(Buffer.concat(chunks));
      if (data.operation === "catalog") return send(200, {models:list()});
      if (!["add","complete"].includes(data.operation)) throw Error("Unknown operation.");
      await load(data.model, data.operation === "add");
      send(200, data.operation === "add" ? {models:list()} : await complete(data));
    } catch (e) {
      send(422,{message:e.message.includes("/") ? "Check the local model installation." : e.message});
    }
  }
  return {handle, load, enabled};
}
