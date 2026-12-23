import { geometryCamera, type DocumentPreview, type GeometryPreview, type RasterPreview, type ResourcePreview, type ScientificPreview } from "./resource-preview-data.js";
import { t } from "./i18n.js";
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => {
  const node = document.createElement(tag); node.textContent = text; node.className = cls; return node;
};
const button = (label: string, action: () => void) => {
  const node = el("button", label, "secondary"); node.type = "button"; node.addEventListener("click", action); return node;
};
/** Presentation of bounded server-decoded samples, independent of scientific admission. */
export function mountStructuredPreview(host: HTMLElement, load: (band?: number) => Promise<ResourcePreview>, unsupported?: () => { destroy(): void }) {
  let current = 0, destroyed = false, clearView: (() => void) | null = null;
  const toolbar = el("div", "", "resource-preview-tools"), content = el("div", "", "resource-preview-content"), status = el("p", t("library.loadingPreview"), "muted");
  status.setAttribute("role", "status");
  const details = el("details", "", "resource-preview-details");
  host.replaceChildren(status, toolbar, content, details);
  function geometry(data: GeometryPreview): void {
    const canvas = el("canvas", "", "resource-geometry-canvas"); canvas.tabIndex = 0;
    canvas.setAttribute("aria-label", t("library.text3dPreviewDragOrUse", { format: data.format }));
    content.append(canvas);
    if (!data.positions.length) { content.append(el("p", t("library.noDisplayableGeometryWasReturned"), "muted")); return; }
    let yaw = -0.35, pitch = 0.25, zoom = 1, pointer: { x: number; y: number } | null = null;
    const draw = () => {
      const width = Math.max(200, canvas.clientWidth || 360), height = Math.max(180, canvas.clientHeight || 260), ratio = Math.min(2, globalThis.devicePixelRatio || 1);
      canvas.width = width * ratio; canvas.height = height * ratio;
      const ctx = canvas.getContext("2d"); if (!ctx) return;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0); ctx.clearRect(0, 0, width, height);
      const points = geometryCamera(data.positions, yaw, pitch), scale = Math.min(width, height) * 0.72 * zoom;
      const xy = (i: number) => [width / 2 + points[i * 3]! * scale, height / 2 - points[i * 3 + 1]! * scale];
      const color = (i: number, alpha = 1) => data.colors ? `rgba(${Math.round(data.colors[i * 3]! * 255)},${Math.round(data.colors[i * 3 + 1]! * 255)},${Math.round(data.colors[i * 3 + 2]! * 255)},${alpha})` : `rgba(100,156,190,${alpha})`;
      const faces: { at: number; depth: number }[] = [];
      for (let i = 0; i < data.triangles.length; i += 3) faces.push({ at: i, depth: [0, 1, 2].reduce((sum, n) => sum + points[data.triangles[i + n]! * 3 + 2]!, 0) });
      faces.sort((a, b) => a.depth - b.depth);
      for (const face of faces) {
        const a = data.triangles[face.at]!, b = data.triangles[face.at + 1]!, c = data.triangles[face.at + 2]!;
        const pa = xy(a), pb = xy(b), pc = xy(c); ctx.beginPath(); ctx.moveTo(pa[0]!, pa[1]!); ctx.lineTo(pb[0]!, pb[1]!); ctx.lineTo(pc[0]!, pc[1]!); ctx.closePath();
        ctx.fillStyle = color(a, Math.max(0.4, Math.min(1, 0.7 + face.depth / 5))); ctx.fill(); ctx.strokeStyle = "rgba(40,70,90,.22)"; ctx.lineWidth = 0.5; ctx.stroke();
      }
      ctx.strokeStyle = "#72b3bf"; ctx.lineWidth = 1.3;
      for (let i = 0; i < data.lines.length; i += 2) { const a = xy(data.lines[i]!), b = xy(data.lines[i + 1]!); ctx.beginPath(); ctx.moveTo(a[0]!, a[1]!); ctx.lineTo(b[0]!, b[1]!); ctx.stroke(); }
      if (!data.triangles.length) for (let i = 0; i < points.length / 3; i++) { const p = xy(i); ctx.fillStyle = color(i); ctx.fillRect(p[0]!, p[1]!, 2, 2); }
    };
    const changeZoom = (factor: number) => { zoom = Math.max(0.2, Math.min(10, zoom * factor)); draw(); };
    toolbar.append(button("−", () => changeZoom(0.8)), button("+", () => changeZoom(1.25)), button(t("library.resetView"), () => { yaw = -0.35; pitch = 0.25; zoom = 1; draw(); }), el("span", t("library.dragToRotate"), "muted"));
    canvas.addEventListener("pointerdown", event => { pointer = { x: event.clientX, y: event.clientY }; canvas.setPointerCapture(event.pointerId); canvas.focus(); });
    canvas.addEventListener("pointermove", event => { if (!pointer) return; yaw += (event.clientX - pointer.x) * 0.012; pitch += (event.clientY - pointer.y) * 0.012; pointer = { x: event.clientX, y: event.clientY }; draw(); });
    canvas.addEventListener("pointerup", () => { pointer = null; }); canvas.addEventListener("pointercancel", () => { pointer = null; });
    canvas.addEventListener("wheel", event => { event.preventDefault(); changeZoom(event.deltaY < 0 ? 1.1 : 0.9); }, { passive: false });
    canvas.addEventListener("keydown", event => {
      const steps: Record<string, [number, number]> = { ArrowLeft: [-0.1, 0], ArrowRight: [0.1, 0], ArrowUp: [0, -0.1], ArrowDown: [0, 0.1] };
      const step = steps[event.key]; if (step) { event.preventDefault(); yaw += step[0]; pitch += step[1]; draw(); }
      if (["+", "=", "-"].includes(event.key)) { event.preventDefault(); changeZoom(event.key === "-" ? 0.8 : 1.25); }
    });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(draw); observer?.observe(canvas); clearView = () => observer?.disconnect(); draw();
    status.textContent = t("library.ofVertices", { toLocaleString: data.shown_count.toLocaleString(), toLocaleString2: data.original_count.toLocaleString(), value: data.coordinate_system === "unit_sphere" ? t("library.globeView") : data.coordinate_system ?? t("library.sourceCoordinates") });
  }
  function scientific(data: ScientificPreview): void {
    // A paragraph in the file's own terms, the pictures a format adapter drew of the data where one did,
    // then the values it was all written from, named as the format names them. The limits under the
    // details say what was left out.
    content.append(el("p", data.text, "resource-document-text"));
    for (const image of data.images ?? []) {
      const figure = el("figure", "", "resource-scientific-figure"), img = el("img");
      img.src = image.data_url; img.alt = image.caption || data.format; img.loading = "lazy";
      figure.append(img);
      if (image.caption) figure.append(el("figcaption", image.caption, "muted"));
      content.append(figure);
    }
    if (data.adapter) {
      content.append(el("p", data.adapter.origin === "taught"
        ? t("library.drawnByTaughtReader", { id: data.adapter.id, version: data.adapter.version })
        : t("library.drawnByReader", { id: data.adapter.id }), "muted resource-scientific-reader"));
    }
    const entries = Object.entries(data.facts);
    if (entries.length) {
      const list = el("dl", "", "resource-scientific-facts");
      list.setAttribute("aria-label", t("library.readFromTheHeader", { format: data.format }));
      for (const [key, value] of entries) list.append(el("dt", key.replace(/_/g, " ")), el("dd", typeof value === "number" ? value.toLocaleString() : value));
      content.append(list);
    }
    status.textContent = data.adapter
      ? t("library.factsRead", { format: data.format, count: entries.length })
      : t("library.headerFactsRead", { format: data.format, count: entries.length });
  }
  function raster(data: RasterPreview): void {
    const canvas = el("canvas", "", "resource-raster-canvas"); canvas.width = data.width; canvas.height = data.height;
    canvas.setAttribute("aria-label", t("library.bandOfSampledRaster", { format: data.format, value: data.band + 1, bands: data.bands })); content.append(canvas);
    const finite = data.values.filter((v): v is number => v !== null), low = finite.reduce((a, b) => Math.min(a, b), Infinity), high = finite.reduce((a, b) => Math.max(a, b), -Infinity);
    const ctx = canvas.getContext("2d");
    if (ctx) { const pixels = ctx.createImageData(data.width, data.height);
      data.values.forEach((value, i) => { if (value === null) return; const n = Math.round((high > low ? (value - low) / (high - low) : 0.5) * 255); pixels.data.set([n, n, n, 255], i * 4); });
      ctx.putImageData(pixels, 0, 0);
    }
    if (data.bands > 1) {
      const label = el("label", t("library.band2")), input = el("input"); input.type = "number"; input.min = "1"; input.max = String(data.bands); input.step = "1"; input.value = String(data.band + 1); input.setAttribute("aria-label", t("library.rasterBand"));
      label.append(input); toolbar.append(label, button(t("library.showBand"), () => { const band = Number(input.value); if (Number.isInteger(band) && band >= 1 && band <= data.bands) void render(band - 1); else status.textContent = t("library.chooseABandFrom1", { bands: data.bands }); }));
    }
    status.textContent = t("library.band", { toLocaleString: data.source_width.toLocaleString(), toLocaleString2: data.source_height.toLocaleString(), value: data.band + 1, bands: data.bands, value2: data.wavelength ? ` · ${data.wavelength}` : "" });
    content.append(el("p", finite.length ? t("library.displayStretchMissingSamples", { toPrecision: low.toPrecision(4), toPrecision2: high.toPrecision(4), value: data.values.length - finite.length }) : t("library.noValidSamplesInThis"), "muted"));
  }
  function documentView(data: DocumentPreview): void {
    let section = 0;
    const select = el("select"); select.setAttribute("aria-label", t("library.documentSection"));
    data.sections.forEach((part, index) => { const option = el("option", part.label); option.value = String(index); select.append(option); });
    const previous = button(t("library.previous"), () => { section = Math.max(0, section - 1); draw(); });
    const next = button(t("library.next"), () => { section = Math.min(data.sections.length - 1, section + 1); draw(); });
    const draw = () => {
      previous.disabled = section <= 0; next.disabled = section >= data.sections.length - 1; select.disabled = data.sections.length <= 1;
      content.replaceChildren(); const part = data.sections[section]; if (!part) return;
      select.value = String(section); content.append(el("h4", part.label));
      if (part.text) content.append(el("div", part.text, "resource-document-text"));
      for (const [index, image] of part.images.entries()) { const img = el("img"); img.src = image.data_url; img.alt = t("library.figure", { label: part.label, value: index + 1 }); content.append(img); }
      status.textContent = t("library.ofSections", { toUpperCase: data.format.toUpperCase(), value: section + 1, length: data.sections.length });
    };
    select.addEventListener("change", () => { section = Number(select.value); draw(); });
    // A picker over one section is two disabled buttons and a menu with one entry: chrome that says
    // "there is nothing to choose" in three controls. Only a document with pages gets the pager.
    if (data.sections.length > 1) toolbar.append(previous, select, next);
    draw();
    if (!data.sections.length) status.textContent = t("library.noDocumentSectionsWereReturned");
  }
  async function render(band?: number): Promise<void> {
    const ticket = ++current; status.textContent = t("library.loadingPreview");
    try {
      const record = await load(band); if (destroyed || ticket !== current) return;
      clearView?.(); clearView = null; toolbar.replaceChildren(); content.replaceChildren(); details.replaceChildren(el("summary", t("library.previewDetails")));
      details.append(el("p", t("library.bytes", { path: record.source.path, toLocaleString: record.source.bytes.toLocaleString() }), "muted"));
      for (const limit of record.limits) details.append(el("p", limit, "muted"));
      if (record.preview.kind === "document") documentView(record.preview);
      else if (record.preview.kind === "geometry") geometry(record.preview);
      else if (record.preview.kind === "scientific") scientific(record.preview);
      else raster(record.preview);
    } catch (error) {
      if (destroyed || ticket !== current) return;
      if (unsupported && error && typeof error === "object" && "code" in error && error.code === "unsupported") {
        clearView?.(); const fallback = unsupported(); clearView = () => fallback.destroy(); return;
      }
      status.textContent = error instanceof Error ? error.message : t("library.previewCouldNotBeLoaded");
      toolbar.replaceChildren(button(t("library.retryPreview"), () => void render(band)));
    }
  }
  void render();
  return { destroy() { destroyed = true; current++; clearView?.(); } };
}
