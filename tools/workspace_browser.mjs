// Private stdio helper. Only the launcher chooses the runtime and the library.
// No URLs, selectors, executable code or filesystem paths come from the model.
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const viewport = { width: 960, height: 720 };
const send = message => process.stdout.write(JSON.stringify(message) + "\n");
const selector = "input, textarea, select, button, summary";
const check = value => { if (!value) throw Error("Invalid browser request"); };

// Parse inside an inert template. Construct a new view from passive tags and
// plain field metadata. In particular, no forms, URLs, styles or event handlers
// are copied. Scripts are also disabled at the context and CSP levels.
async function render(page, source) {
  await page.setContent(`<!doctype html><html lang="en"><head>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
    <style>
      body{margin:24px;max-width:880px;color:#222;background:white;font:18px/1.5 system-ui}
      input,button,select,textarea{font:inherit;margin:6px;padding:4px}
      input[type=checkbox],input[type=radio]{width:20px;height:20px;vertical-align:middle}
      label,summary,select,button{display:block} textarea{display:block;min-width:360px}
    </style></head><body></body></html>`);
  await page.evaluate(html => {
    const tags = new Set(("p br b em strong span div h1 h2 h3 h4 h5 h6 article section label " +
      "ol ul li table th td tr tbody thead details summary button input select option textarea fieldset legend").split(" "));
    const discarded = new Set("script style title link meta iframe object embed svg math noscript template audio video".split(" "));
    const template = document.createElement("template");
    template.innerHTML = html;
    let count = 0;
    function append(parent, node, depth) {
      if (++count > 3000 || depth > 40) throw Error("Page too large");
      if (node.nodeType === Node.TEXT_NODE) { parent.append(node.data); return; }
      const tag = node.localName;
      if (!tag || discarded.has(tag) || node.hasAttribute("hidden")) return;
      let target = parent;
      if (tags.has(tag)) {
        if (tag === "input" && !["text","search","checkbox","radio","number","email","tel"].includes(node.type)) return;
        target = document.createElement(tag);
        if (tag === "input") target.type = node.type;
        if (tag === "button") target.type = "button";
        for (const key of ["id", "for", "name", "aria-label", "placeholder", "value", "checked",
          "disabled", "readonly", "selected", "open"]) {
          if (node.hasAttribute(key)) target.setAttribute(key, node.getAttribute(key).slice(0, 256));
        }
        parent.append(target);
      }
      for (const child of node.childNodes) append(target, child, depth + 1);
    }
    for (const child of template.content.childNodes) append(document.body, child, 0);
  }, source);
}

async function observe(page, visual) {
  const state = await page.evaluate(query => {
    const elements = Array.from(document.querySelectorAll(query));
    if (elements.length > 40) throw Error("Too many controls");
    const controls = elements.flatMap((item, index) => {
      const box = item.getBoundingClientRect();
      if (!box.width || !box.height || item.matches(":disabled") || item.readOnly) return [];
      const x = Math.floor(box.left + box.width / 2), y = Math.floor(box.top + box.height / 2);
      const kind = item.type || item.localName;
      const label = (item.getAttribute("aria-label") || item.labels?.[0]?.innerText ||
        item.placeholder || item.name || item.innerText || item.id || kind).trim().slice(0, 80);
      const value = ["checkbox", "radio"].includes(kind) ? item.checked :
        kind === "summary" ? !!item.parentElement.open : (item.value || "").slice(0, 256);
      const options = item.options && Array.from(item.options).filter(o => !o.disabled)
        .slice(0, 30).map(o => ({value: o.value.slice(0, 100), label: o.text.slice(0, 100)}));
      return [{id: index + 1, kind, label, value, options, x, y}];
    });
    return { controls, visible: document.body.innerText.slice(0, 800) };
  }, selector);
  const png = await page.screenshot({timeout: 5000});
  state.sha256 = createHash("sha256").update(png).digest("hex");
  if (visual) state.png = png.toString("base64");
  return state;
}

async function apply(page, state, action) {
  const {id, value} = action;
  const control = state.controls.find(c => c.id === id);
  check(control);
  const field = page.locator(selector).nth(id - 1);
  await field.scrollIntoViewIfNeeded();
  if (["checkbox","radio","summary","button"].includes(control.kind)) {
    check(value === undefined);
    if (control.kind === "radio") check(!control.value);
    await field.click();
    if (control.kind === "button") check(await field.evaluate(node => node === document.activeElement));
  } else {
    check(typeof value === "string" && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value));
    if (control.kind === "select-one") {
      check(control.options.some(o => o.value === value));
      await field.selectOption({value});
    } else {
      await field.fill(value);
    }
  }
  return control;
}

let browser;
try {
  const {chromium} = await import(pathToFileURL(process.env.IMBRA_PLAYWRIGHT_MODULE).href);
  const lines = createInterface({input: process.stdin, crlfDelay: Infinity});
  let page, state, visual, count = 0;
  for await (const line of lines) {
    const input = JSON.parse(line);
    if (!page) {
      check(typeof input.html === "string" && input.html.length <= 65536);
      visual = input.visual === true;
      browser = await chromium.launch({ headless: true, chromiumSandbox: true, timeout: 10000,
        executablePath: process.env.IMBRA_BROWSER_EXECUTABLE,
        args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"] });
      const context = await browser.newContext({viewport, javaScriptEnabled: false, offline: true,
        serviceWorkers: "block", permissions: [], acceptDownloads: false });
      await context.route("**/*", route => route.abort());
      page = await context.newPage();
      page.setDefaultTimeout(3500);
      await render(page, input.html);
    } else {
      check(++count <= 8);
      const prior = await apply(page, state, input);
      state = await observe(page, visual);
      const result = state.controls.find(c => c.id === input.id);
      check(result && (prior.kind === "button" ||
        result.value === (input.value === undefined ? !prior.value : input.value)));
      check(page.url() === "about:blank");
      send(state);
      continue;
    }
    state = await observe(page, visual);
    send(state);
  }
} catch {
  send({error:"The private browser could not open the page or verify the requested change."});
  process.exitCode = 1;
} finally {
  await browser?.close();
}
