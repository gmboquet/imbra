import { element as el, emptyState, type PanelContext, type PanelDefinition, type PanelHandle } from "./panel-frame.js";
import { t } from "./i18n.js";
import { refusedCounts, type GeoScene, type SceneArray } from "./geo-scene-data.js";
import {
  DEFAULT_CAMERA,
  FrameRate,
  amplitudeColour,
  amplitudeLegend,
  explodedOffset,
  legendStops,
  levelFor,
  bookmarkMatches,
  cameraPosition,
  capabilityOf,
  describePick,
  detailFor,
  dolly,
  fieldRange,
  fromBox,
  limitsOf,
  markerPosition,
  orbit,
  type LegendStop,
  pan,
  rampColour,
  sampleField,
  surfacesFor,
  toBox,
  type CameraBookmark,
  type CameraState,
  type Pick,
} from "./geo-scene-view.js";

/**
 * The reconstructed geological scene.
 *
 * Beside `panel-seismic-volume`, not instead of it. That panel renders an index-space cube and says
 * so in its own footer; it stays correct for what it claims and keeps working for volumes that have
 * no registration. This one refuses to draw anything without a coordinate frame, which is the
 * difference between a picture of an array and a reconstruction somebody can measure.
 *
 * What that buys, in the order the plan asks for it: physical aspect with declared vertical
 * exaggeration; horizons and faults as lit surfaces rather than a point cloud; wells whose paths say
 * whether they were surveyed; a posterior field with a separate uncertainty mode and unobserved
 * regions left visibly unobserved; clipping; picking that reports a position in the survey's own
 * units and the evidence behind it; camera bookmarks that notice when the geometry moved; and a
 * render loop, so the frame rate is a number on screen rather than an aspiration.
 */

interface Loaded {
  positions: Float32Array;
  indices: Uint16Array;
  uncertainty: Float32Array | null;
}

/** Fetch an array and refuse it unless it hashes to what the manifest promised. */
async function fetchArray(a: SceneArray): Promise<ArrayBuffer> {
  const response = await fetch(a.url);
  if (!response.ok) throw new Error(`${a.url}: HTTP ${response.status}`);
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== a.bytes) throw new Error(`${a.url}: expected ${a.bytes} bytes, got ${bytes.byteLength}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("");
  // Same discipline the volume panel already applies. A scene assembled from unverified arrays is a
  // scene whose provenance chain has a hole in exactly the place the audience is asked to trust it.
  if (hex !== a.sha256) throw new Error(`${a.url}: digest does not match the manifest`);
  return bytes;
}

/**
 * The colour range a field is drawn on, shared between a prior and the posterior it belongs to.
 *
 * Each mode used to range over its own values, so toggling prior/posterior rescaled the colours and
 * the two were drawn identically however far apart they were — destroying the single comparison the
 * toggle exists to make. A prior and a posterior are two estimates of the same quantity in the same
 * unit, so they belong on one scale; the standard deviation is a different quantity and keeps its
 * own, which is why it is not folded in here.
 */
function sharedRange(
  values: Float32Array,
  other: Float32Array | null,
  support: Uint8Array | null,
): { low: number; high: number } | null {
  const mine = fieldRange(values, support);
  if (other === null) return mine;
  const theirs = fieldRange(other, support);
  if (mine === null) return theirs;
  if (theirs === null) return mine;
  return { low: Math.min(mine.low, theirs.low), high: Math.max(mine.high, theirs.high) };
}

export function mountGeoScene(body: HTMLElement, scene: GeoScene, raw: unknown, context: PanelContext): PanelHandle {
  const root = el("div", "geo-scene");
  body.append(root);
  root.append(el("p", "geo-scene-note", t("geoscience.verifying", { label: scene.label })));

  let disposed = false;
  let release = (): void => {};
  let camera: CameraState = { ...DEFAULT_CAMERA };
  let exaggeration = Number(context.params["exaggeration"] ?? 1);
  let alternative: string | null = (context.params["alternative"] as string) ?? null;
  let showUncertainty = context.params["uncertainty"] === true;
  let showPrior = false;
  let clip = 1;
  let clipAxis: "northing" | "easting" | "vertical" = "northing";
  let exploded = 0;
  let opacity = 0.92;
  let gain = 1;
  const capability = capabilityOf(scene);
  const bookmarks: CameraBookmark[] = [];
  const rate = new FrameRate();
  let lastPick: Pick | null = null;

  async function load(): Promise<void> {
    const surfaces = new Map<string, Loaded>();
    for (const surface of scene.surfaces) {
      const positions = new Float32Array(await fetchArray(surface.positions));
      const indices = new Uint16Array(await fetchArray(surface.indices));
      const uncertainty = surface.uncertainty ? new Float32Array(await fetchArray(surface.uncertainty)) : null;
      surfaces.set(surface.surfaceID, { positions, indices, uncertainty });
    }
    const wellPaths = new Map<string, Float32Array>();
    for (const well of scene.wells) wellPaths.set(well.wellID, new Float32Array(await fetchArray(well.path)));

    /*
     * The posterior, and its prior when the scene carries one.
     *
     * Paired by id — `<id>:prior` belongs to `<id>` — so a comparison is only offered when both
     * halves are actually present. The plan's Bayesian gate asks the audience to "compare prior and
     * posterior"; offering the control against a scene with only one of them would make that
     * comparison a thing the interface claims and cannot do.
     */
    const posteriors = scene.fields.filter((f) => !f.fieldID.endsWith(":prior"));
    const priorOf = (id: string): typeof scene.fields[number] | undefined =>
      scene.fields.find((f) => f.fieldID === `${id}:prior`);

    const volume = scene.volumes[0] ?? null;
    const volumeLevels: Array<Uint8Array | Float32Array> = [];
    if (volume) {
      for (const level of volume.levels) {
        const bytes = await fetchArray(level.amplitudes);
        volumeLevels.push(level.amplitudes.dtype === "uint8" ? new Uint8Array(bytes) : new Float32Array(bytes));
      }
    }

    const field = posteriors[0] ?? null;
    const prior = field ? priorOf(field.fieldID) ?? null : null;
    const priorMean = prior ? new Float32Array(await fetchArray(prior.mean)) : null;
    const fieldMean = field ? new Float32Array(await fetchArray(field.mean)) : null;
    const fieldSupport = field?.support ? new Uint8Array(await fetchArray(field.support)) : null;
    const fieldSigma = field?.uncertainty ? new Float32Array(await fetchArray(field.uncertainty)) : null;
    if (disposed) return;

    // @ts-ignore Pinned r170 browser module, vendored alongside the other browser dependencies.
    const THREE = await import("../vendor/three/three.module.js");
    if (disposed) return;

    root.replaceChildren();
    root.dataset["ready"] = "true";
    const toolbar = el("div", "geo-scene-toolbar");
    const stage = el("div", "geo-scene-stage");
    const readout = el("output", "geo-scene-readout");
    const footer = el("div", "geo-scene-footer");
    root.append(toolbar, stage, readout, footer);

    const three = new THREE.Scene();
    three.background = new THREE.Color("#0b1a20");
    const view = new THREE.PerspectiveCamera(38, 1, 0.005, 200);
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.localClippingEnabled = true;
    stage.append(renderer.domElement);
    renderer.domElement.setAttribute("aria-label", t("geoscience.rotateZoomAndCutThrough", { label: scene.label }));

    /*
     * Light, so shape is visible.
     *
     * The existing viewer uses `MeshBasicMaterial` throughout, which is unlit — a fault surface drawn
     * that way is a flat silhouette and its dip cannot be read. A key light and a soft fill are the
     * minimum that makes geometry legible; the hemisphere light keeps the underside from going black,
     * because half of what a reader wants to look at is the underside of a horizon.
     */
    three.add(new THREE.HemisphereLight(0xdfe9ec, 0x28323a, 0.85));
    const key = new THREE.DirectionalLight(0xffffff, 1.1);
    key.position.set(2, 4, 3);
    three.add(key);

    const world = new THREE.Group();
    three.add(world);

    // The survey box, drawn to the frame's real aspect rather than as a cube.
    const aspectBox = (() => {
      const p = [
        toBox(scene, { x: scene.frame.extent[0], y: scene.frame.extent[1], z: scene.frame.extent[2] }, exaggeration),
        toBox(scene, { x: scene.frame.extent[3], y: scene.frame.extent[4], z: scene.frame.extent[5] }, exaggeration),
      ];
      return { w: Math.abs(p[1]!.x - p[0]!.x), h: Math.abs(p[1]!.y - p[0]!.y), d: Math.abs(p[1]!.z - p[0]!.z) };
    })();
    const outline = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(aspectBox.w, aspectBox.h, aspectBox.d)),
      new THREE.LineBasicMaterial({ color: 0x6f8a92 }),
    );
    world.add(outline);

    /*
     * A clipping plane, so the reader can cut into the reconstruction rather than only around it.
     *
     * One plane on the northing axis to begin with: it is the cut that answers "what is inside this
     * closure", and an arbitrary-orientation plane is a control with three more degrees of freedom
     * than anybody wants before they have seen the inside once.
     */
    const clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), aspectBox.d / 2);

    const surfaceMeshes: Array<{ id: string; mesh: unknown; kind: "horizon" | "fault" }> = [];
    for (const surface of scene.surfaces) {
      const loaded = surfaces.get(surface.surfaceID);
      if (!loaded) continue;
      const geometry = new THREE.BufferGeometry();
      const boxed = new Float32Array(loaded.positions.length);
      for (let i = 0; i < loaded.positions.length; i += 3) {
        const p = toBox(
          scene,
          { x: loaded.positions[i]!, y: loaded.positions[i + 1]!, z: loaded.positions[i + 2]! },
          exaggeration,
        );
        boxed[i] = p.x;
        boxed[i + 1] = p.y;
        boxed[i + 2] = p.z;
      }
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(boxed, 3));
      geometry.setIndex(new THREE.Uint16BufferAttribute(loaded.indices, 1));
      geometry.computeVertexNormals();

      /*
       * Uncertainty as a per-vertex tint, and only where there is uncertainty to show.
       *
       * A surface with `null` uncertainty renders unshaded. It must not look like a surface whose
       * uncertainty was computed and found to be small, which is what a default of zero would produce
       * — and which is the specific substitution the plan forbids.
       */
      if (loaded.uncertainty && showUncertainty) {
        const sigma = loaded.uncertainty;
        let low = Number.POSITIVE_INFINITY;
        let high = Number.NEGATIVE_INFINITY;
        for (const v of sigma) { if (Number.isFinite(v)) { low = Math.min(low, v); high = Math.max(high, v); } }
        const colours = new Float32Array(sigma.length * 3);
        for (let i = 0; i < sigma.length; i += 1) {
          const [r, g, b] = rampColour(sigma[i]!, low, high);
          colours[i * 3] = r / 255;
          colours[i * 3 + 1] = g / 255;
          colours[i * 3 + 2] = b / 255;
        }
        geometry.setAttribute("color", new THREE.Float32BufferAttribute(colours, 3));
      }

      const material = new THREE.MeshStandardMaterial({
        color: surface.kind === "fault" ? 0xd98b5a : 0x6fb3a8,
        // Restrained, because the plan asks for materials that make structure understandable rather
        // than for a rendering that looks like a photograph of rock nobody has photographed.
        roughness: 0.85,
        metalness: 0.02,
        side: THREE.DoubleSide,
        flatShading: false,
        transparent: surface.kind === "horizon",
        opacity: surface.kind === "horizon" ? 0.92 : 1,
        clippingPlanes: [clipPlane],
        ...(loaded.uncertainty && showUncertainty ? { vertexColors: true } : {}),
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.userData = { kind: "surface", id: surface.surfaceID, label: surface.label };
      world.add(mesh);
      surfaceMeshes.push({ id: surface.surfaceID, mesh, kind: surface.kind });
    }

    const wellLines: Array<{ id: string; line: unknown }> = [];
    const markerMeshes: unknown[] = [];
    for (const well of scene.wells) {
      const path = wellPaths.get(well.wellID);
      if (!path) continue;
      const boxed = new Float32Array(path.length);
      for (let i = 0; i < path.length; i += 3) {
        const p = toBox(scene, { x: path[i]!, y: path[i + 1]!, z: path[i + 2]! }, exaggeration);
        boxed[i] = p.x;
        boxed[i + 1] = p.y;
        boxed[i + 2] = p.z;
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(boxed, 3));
      // A constructed stick is dashed and a surveyed path is solid, so the difference between a
      // measured trajectory and one built from a surface location is visible without reading a label.
      const material = well.surveyed
        ? new THREE.LineBasicMaterial({ color: 0xf2e9c8 })
        : new THREE.LineDashedMaterial({ color: 0xb9a97c, dashSize: 0.02, gapSize: 0.014 });
      const line = new THREE.Line(geometry, material);
      if (!well.surveyed) (line as { computeLineDistances(): void }).computeLineDistances();
      line.userData = { kind: "well", id: well.wellID, label: well.label };
      world.add(line);
      wellLines.push({ id: well.wellID, line });

      /*
       * Formation markers, on the path where they were picked.
       *
       * Read from the manifest since the contract was written and drawn by nothing, which made the
       * wells decorative: a well is in a subsurface scene so a reader can see where the tops are
       * against the horizons, and a bare line answers none of that. Penobscot L-30 carries nineteen,
       * seven of them named pay sands.
       */
      for (const marker of well.markers) {
        const at = markerPosition(path, marker.depth, scene.frame.verticalIncreasesDownward);
        if (!at) continue;
        const p = toBox(scene, at, exaggeration);
        const disc = new THREE.Mesh(
          new THREE.SphereGeometry(0.006, 10, 8),
          new THREE.MeshStandardMaterial({ color: 0x8fd6c4, roughness: 0.6 }),
        );
        disc.position.set(p.x, p.y, p.z);
        disc.userData = {
          kind: "well",
          id: well.wellID,
          label: `${well.label} — ${marker.label}`,
        };
        world.add(disc);
        markerMeshes.push(disc);
      }
    }

    /*
     * The property field, as points at the stride the current distance justifies.
     *
     * Points rather than a raymarched volume for this pass: a volume shader is the right end state and
     * it needs a `Data3DTexture` per mode plus a transfer-function editor, which is a larger piece than
     * the rest of this panel put together. Points render the same numbers at the same positions with
     * the same colour rule, and — unlike a volume — every one of them can be picked and read back
     * against the source array, which is what makes the picture checkable.
     */
    /*
     * The seismic amplitudes, at the pyramid level the camera's distance justifies.
     *
     * Points rather than a raymarched `Data3DTexture` for this pass. A volume shader is the right end
     * state and it wants a transfer-function editor and per-mode textures behind it; points draw the
     * same samples at the same positions through the same transfer function, and — unlike a raymarch
     * — every one of them can be picked and read back against the source array, which is the property
     * that lets somebody check the picture rather than admire it.
     *
     * Only the samples near the current cut are drawn. The whole cube at once is an opaque brick that
     * hides the geometry it is supposed to sit behind, and Penobscot's is 435 million samples.
     */
    let volumePoints: unknown = null;
    const buildVolume = (): void => {
      for (const disc of markerMeshes) {
        (disc as { geometry: { dispose(): void }; material: { dispose(): void } }).geometry.dispose();
        (disc as { material: { dispose(): void } }).material.dispose();
      }
      if (volumePoints) {
        world.remove(volumePoints as never);
        (volumePoints as { geometry: { dispose(): void }; material: { dispose(): void } }).geometry.dispose();
        (volumePoints as { material: { dispose(): void } }).material.dispose();
        volumePoints = null;
      }
      if (!volume || volumeLevels.length === 0) return;
      const index = levelFor(camera.distance, volume.levels.length);
      const level = volume.levels[index]!;
      const values = volumeLevels[index]!;
      const scale = values instanceof Uint8Array ? (v: number) => v / 127.5 - 1 : (v: number) => v;
      const positions: number[] = [];
      const colours: number[] = [];
      // The slab the cut exposes, so the reader sees the section they placed rather than the outside
      // of a solid block.
      const slab = 0.06;
      for (let i = 0; i < level.shape[0]; i += 1) {
        for (let j = 0; j < level.shape[1]; j += 1) {
          const y = level.origin[1] + j * level.spacing[1];
          for (let k = 0; k < level.shape[2]; k += 1) {
            const flat = (i * level.shape[1] + j) * level.shape[2] + k;
            const raw = values[flat];
            if (raw === undefined) continue;
            const p = toBox(scene, {
              x: level.origin[0] + i * level.spacing[0],
              y,
              z: level.origin[2] + k * level.spacing[2],
            }, exaggeration);
            const along = clipAxis === "northing" ? p.z : clipAxis === "easting" ? p.x : p.y;
            const span = clipAxis === "northing" ? aspectBox.d : clipAxis === "easting" ? aspectBox.w : aspectBox.h;
            if (Math.abs(along - (clip - 0.5) * span) > slab) continue;
            positions.push(p.x, p.y, p.z);
            const [r, g, b] = amplitudeColour(scale(raw), gain);
            colours.push(r / 255, g / 255, b / 255);
          }
        }
      }
      if (positions.length === 0) return;
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      geometry.setAttribute("color", new THREE.Float32BufferAttribute(colours, 3));
      const points = new THREE.Points(
        geometry,
        new THREE.PointsMaterial({ size: 0.006, vertexColors: true }),
      );
      points.userData = { kind: "volume", id: volume.volumeID, label: volume.label };
      world.add(points);
      volumePoints = points;
    };
    buildVolume();

    let fieldPoints: unknown = null;
    const buildField = (): void => {
      if (fieldPoints) {
        world.remove(fieldPoints as never);
        (fieldPoints as { geometry: { dispose(): void }; material: { dispose(): void } }).geometry.dispose();
        (fieldPoints as { material: { dispose(): void } }).material.dispose();
        fieldPoints = null;
      }
      if (!field || !fieldMean) return;
      const values = showPrior && priorMean ? priorMean
        : showUncertainty && fieldSigma ? fieldSigma
        : fieldMean;
      // Prior and posterior share a scale; the standard deviation keeps its own.
      const range = showUncertainty && fieldSigma
        ? fieldRange(values, fieldSupport)
        : sharedRange(values, showPrior ? fieldMean : priorMean, fieldSupport);
      if (!range) return;
      const stride = detailFor(camera.distance).fieldStride;
      const positions: number[] = [];
      const colours: number[] = [];
      for (let i = 0; i < field.shape[0]; i += stride) {
        for (let j = 0; j < field.shape[1]; j += stride) {
          for (let k = 0; k < field.shape[2]; k += stride) {
            const flat = (i * field.shape[1] + j) * field.shape[2] + k;
            const v = values[flat];
            if (v === undefined || !Number.isFinite(v)) continue;
            const supported = fieldSupport === null ? true : fieldSupport[flat] !== 0;
            const p = toBox(scene, {
              x: field.origin[0] + i * field.spacing[0],
              y: field.origin[1] + j * field.spacing[1],
              z: field.origin[2] + k * field.spacing[2],
            }, exaggeration);
            positions.push(p.x, p.y, p.z);
            const [r, g, b] = rampColour(v, range.low, range.high, supported);
            colours.push(r / 255, g / 255, b / 255);
          }
        }
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      geometry.setAttribute("color", new THREE.Float32BufferAttribute(colours, 3));
      const points = new THREE.Points(
        geometry,
        new THREE.PointsMaterial({ size: 0.008 * stride, vertexColors: true, transparent: true, opacity: 0.75, clippingPlanes: [clipPlane] }),
      );
      points.userData = { kind: "field", id: field.fieldID, label: field.label };
      world.add(points);
      fieldPoints = points;
    };
    buildField();

    const visible = (): void => {
      const shown = new Set(surfacesFor(scene, alternative).map((s) => s.surfaceID));
      for (const { id, mesh } of surfaceMeshes) (mesh as { visible: boolean }).visible = shown.has(id);
    };
    visible();

    /* ------------------------------------------------------------------------------- the controls */

    const button = (text: string, run: () => void, pressed?: boolean): HTMLButtonElement => {
      const b = el("button", "geo-scene-button", text) as HTMLButtonElement;
      b.type = "button";
      if (pressed !== undefined) b.setAttribute("aria-pressed", String(pressed));
      b.addEventListener("click", run);
      toolbar.append(b);
      return b;
    };

    const exaggerationLabel = el("label", "geo-scene-field", t("geoscience.vertical", { exaggeration }));
    const exaggerationInput = el("input") as HTMLInputElement;
    exaggerationInput.type = "range";
    exaggerationInput.min = "1";
    exaggerationInput.max = "10";
    exaggerationInput.step = "0.5";
    exaggerationInput.value = String(exaggeration);
    exaggerationInput.setAttribute("aria-label", t("geoscience.verticalExaggeration"));
    exaggerationLabel.append(exaggerationInput);
    toolbar.append(exaggerationLabel);

    /*
     * Which way the cut runs.
     *
     * "Arbitrary section placement" in full generality is a plane with three more degrees of freedom
     * than anybody wants before they have seen the inside once, and a control nobody can aim is worse
     * than three they can. These are the three sections an interpreter actually asks for by name —
     * inline, crossline, and a horizontal slice — and the slider then places it.
     */
    const axisSelect = el("select", "geo-scene-select") as HTMLSelectElement;
    axisSelect.setAttribute("aria-label", t("geoscience.sectionOrientation"));
    for (const [value, text] of [["northing", "Crossline section"], ["easting", "Inline section"], ["vertical", "Time slice"]]) {
      const option = el("option", "", text!) as HTMLOptionElement;
      option.value = value!;
      axisSelect.append(option);
    }
    toolbar.append(axisSelect);
    axisSelect.addEventListener("change", () => {
      clipAxis = axisSelect.value as typeof clipAxis;
      applyClip();
      buildVolume();
    });

    const clipLabel = el("label", "geo-scene-field", t("geoscience.cut"));
    const clipInput = el("input") as HTMLInputElement;
    clipInput.type = "range";
    clipInput.min = "0";
    clipInput.max = "1";
    clipInput.step = "0.01";
    clipInput.value = "1";
    clipInput.setAttribute("aria-label", t("geoscience.cutThroughTheScene"));
    clipLabel.append(clipInput);
    toolbar.append(clipLabel);
    const applyClip = (): void => {
      const normal = clipAxis === "northing" ? [0, 0, -1] : clipAxis === "easting" ? [-1, 0, 0] : [0, -1, 0];
      const span = clipAxis === "northing" ? aspectBox.d : clipAxis === "easting" ? aspectBox.w : aspectBox.h;
      clipPlane.normal.set(normal[0]!, normal[1]!, normal[2]!);
      clipPlane.constant = (clip - 0.5) * span + span / 2;
    };
    clipInput.addEventListener("input", () => {
      clip = Number(clipInput.value);
      applyClip();
      // The exposed slab of amplitudes follows the cut, so the section a reader placed is the section
      // they see rather than the outside of a solid block.
      buildVolume();
    });

    /*
     * Exploded layers, with the indicator the plan asks for by name.
     *
     * A separated stack of horizons is a picture of geology that does not exist, so the moment the
     * slider leaves zero the scene says so in words. Somebody arriving at a screenshot with no
     * indicator would read the gaps as stratigraphic thickness.
     */
    const explodedNote = el("span", "geo-scene-exploded", "");
    const explodedLabel = el("label", "geo-scene-field", t("geoscience.explode"));
    const explodedInput = el("input") as HTMLInputElement;
    explodedInput.type = "range";
    explodedInput.min = "0";
    explodedInput.max = "0.5";
    explodedInput.step = "0.01";
    explodedInput.value = "0";
    explodedInput.setAttribute("aria-label", t("geoscience.separateTheLayers"));
    explodedLabel.append(explodedInput);
    toolbar.append(explodedLabel);
    const applyExploded = (): void => {
      const horizons = surfaceMeshes.filter((m) => m.kind === "horizon");
      for (const [index, entry] of horizons.entries()) {
        (entry.mesh as { position: { y: number } }).position.y = explodedOffset(index, horizons.length, exploded);
      }
      explodedNote.textContent = exploded > 0
        ? t("geoscience.layersSeparatedByOfThe", { toFixed: exploded.toFixed(2) })
        : "";
      explodedNote.dataset["on"] = String(exploded > 0);
    };
    explodedInput.addEventListener("input", () => {
      exploded = Number(explodedInput.value);
      applyExploded();
    });

    // Opacity, so a horizon can be seen through to what is under it without being removed.
    const opacityLabel = el("label", "geo-scene-field", t("geoscience.opacity"));
    const opacityInput = el("input") as HTMLInputElement;
    opacityInput.type = "range";
    opacityInput.min = "0.15";
    opacityInput.max = "1";
    opacityInput.step = "0.01";
    opacityInput.value = String(opacity);
    opacityInput.setAttribute("aria-label", t("geoscience.surfaceOpacity"));
    opacityLabel.append(opacityInput);
    toolbar.append(opacityLabel);
    opacityInput.addEventListener("input", () => {
      opacity = Number(opacityInput.value);
      for (const { mesh, kind } of surfaceMeshes) {
        const material = (mesh as { material: { opacity: number; transparent: boolean; needsUpdate: boolean } }).material;
        material.transparent = opacity < 1 || kind === "horizon";
        material.opacity = opacity;
        material.needsUpdate = true;
      }
    });

    if (capability.volume) {
      /*
       * A display gain, named as one.
       *
       * The plan forbids a cosmetic contrast change silently altering a scientific comparison, so the
       * control says what it is and the legend below moves with it. It scales the transfer function
       * and nothing else; no sample is changed.
       */
      const gainLabel = el("label", "geo-scene-field", t("geoscience.seismicGain1"));
      const gainInput = el("input") as HTMLInputElement;
      gainInput.type = "range";
      gainInput.min = "0.25";
      gainInput.max = "4";
      gainInput.step = "0.25";
      gainInput.value = "1";
      gainInput.setAttribute("aria-label", t("geoscience.seismicDisplayGain"));
      gainLabel.append(gainInput);
      toolbar.append(gainLabel);
      gainInput.addEventListener("input", () => {
        gain = Number(gainInput.value);
        gainLabel.firstChild!.textContent = t("geoscience.seismicGain", { gain });
        buildVolume();
        renderLegend();
      });
    }

    let priorButton: HTMLButtonElement | null = null;
    if (capability.priorComparison) {
      priorButton = button(t("geoscience.showPrior"), () => {
        showPrior = !showPrior;
        priorButton!.textContent = showPrior ? t("geoscience.showPosterior") : t("geoscience.showPrior");
        priorButton!.setAttribute("aria-pressed", String(showPrior));
        buildField();
        renderLegend();
      }, false);
    } else if (capability.priorBecause) {
      const disabled = button(t("geoscience.showPrior"), () => {});
      disabled.disabled = true;
      disabled.title = capability.priorBecause;
    }

    let uncertaintyButton: HTMLButtonElement | null = null;
    if (capability.uncertainty) {
      uncertaintyButton = button(t("geoscience.uncertainty"), () => {
        showUncertainty = !showUncertainty;
        uncertaintyButton!.setAttribute("aria-pressed", String(showUncertainty));
        context.setParams({ ...context.params, uncertainty: showUncertainty });
        buildField();
        renderLegend();
      }, showUncertainty);
    } else if (capability.uncertaintyBecause) {
      // Offered and explained, rather than absent. A control that is simply missing is
      // indistinguishable from one that was never built.
      const disabled = button(t("geoscience.uncertainty"), () => {});
      disabled.disabled = true;
      disabled.title = capability.uncertaintyBecause;
    }

    if (capability.alternatives.length > 1) {
      const select = el("select", "geo-scene-select") as HTMLSelectElement;
      select.setAttribute("aria-label", t("geoscience.structuralInterpretation"));
      const all = el("option", "", t("geoscience.allInterpretations")) as HTMLOptionElement;
      all.value = "";
      select.append(all);
      for (const name of capability.alternatives) {
        const option = el("option", "", name) as HTMLOptionElement;
        option.value = name;
        select.append(option);
      }
      select.value = alternative ?? "";
      select.addEventListener("change", () => {
        alternative = select.value === "" ? null : select.value;
        context.setParams({ ...context.params, alternative });
        visible();
        draw();
      });
      toolbar.append(select);
    }

    const bookmarkBar = el("div", "geo-scene-bookmarks");
    button(t("geoscience.saveView"), () => {
      const saved: CameraBookmark = {
        label: `View ${bookmarks.length + 1}`,
        sceneID: scene.sceneID,
        revision: scene.revision,
        camera: { ...camera, target: { ...camera.target } },
      };
      bookmarks.push(saved);
      renderBookmarks();
    });
    function renderBookmarks(): void {
      bookmarkBar.replaceChildren();
      for (const saved of bookmarks) {
        const state = bookmarkMatches(saved, scene);
        const b = el("button", "geo-scene-bookmark", saved.label) as HTMLButtonElement;
        b.type = "button";
        if (state === "restructured") {
          // The geometry moved under the bookmark. Reopening it silently would show a different scene
          // from the same angle, which is the one thing a saved scientific view must not do.
          b.dataset["stale"] = "true";
          b.title = t("geoscience.savedAtRevisionThisScene", { revision: saved.revision, revision2: scene.revision });
        }
        b.addEventListener("click", () => {
          camera = { ...saved.camera, target: { ...saved.camera.target } };
          draw();
        });
        bookmarkBar.append(b);
      }
    }

    exaggerationInput.addEventListener("input", () => {
      exaggeration = Number(exaggerationInput.value);
      exaggerationLabel.firstChild!.textContent = t("geoscience.vertical", { exaggeration });
      context.setParams({ ...context.params, exaggeration });
      // Geometry is in box coordinates, so a change of exaggeration is a rebuild rather than a
      // transform: the alternative is a scaled group, which would also scale the lighting normals.
      rebuild();
    });

    function rebuild(): void {
      release();
      root.replaceChildren();
      void load().catch(fail);
    }

    /* -------------------------------------------------------------------------------- interaction */

    let dragging: "orbit" | "pan" | null = null;
    let px = 0;
    let py = 0;
    renderer.domElement.addEventListener("pointerdown", (event: PointerEvent) => {
      dragging = event.shiftKey || event.button === 1 ? "pan" : "orbit";
      px = event.clientX;
      py = event.clientY;
      renderer.domElement.setPointerCapture(event.pointerId);
    });
    renderer.domElement.addEventListener("pointermove", (event: PointerEvent) => {
      if (!dragging) return;
      const dx = event.clientX - px;
      const dy = event.clientY - py;
      px = event.clientX;
      py = event.clientY;
      camera = dragging === "orbit"
        ? orbit(camera, -dx * 0.006, dy * 0.005)
        : pan(camera, -dx * 0.0025 * camera.distance, dy * 0.0025 * camera.distance);
    });
    renderer.domElement.addEventListener("pointerup", () => { dragging = null; });
    renderer.domElement.addEventListener("wheel", (event: WheelEvent) => {
      event.preventDefault();
      camera = dolly(camera, event.deltaY > 0 ? 1.08 : 1 / 1.08);
    }, { passive: false });

    /*
     * Picking, which is what "show source evidence" is built on.
     *
     * A reader selects a feature and gets its position in the survey's own units, the value under the
     * cursor with its unit, and the artifact and call ids behind it — and can then open those. Without
     * this the scene is a picture; with it, it is an index into the evidence.
     */
    const raycaster = new THREE.Raycaster();
    raycaster.params.Points = { threshold: 0.012 };
    renderer.domElement.addEventListener("click", (event: MouseEvent) => {
      const bounds = renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((event.clientX - bounds.left) / bounds.width) * 2 - 1,
        -((event.clientY - bounds.top) / bounds.height) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, view);
      const hits = raycaster.intersectObjects(world.children, false);
      const hit = hits.find((h: { object: { userData?: { kind?: string } } }) => h.object.userData?.kind);
      if (!hit) {
        lastPick = null;
        readout.textContent = t("geoscience.nothingUnderThePointer");
        return;
      }
      const data = hit.object.userData as { kind: Pick["kind"]; id: string; label: string };
      const at = fromBox(scene, { x: hit.point.x, y: hit.point.y, z: hit.point.z }, exaggeration);
      let value: Pick["value"] = null;
      if (data.kind === "field" && field && fieldMean) {
        const sampled = sampleField(field, showUncertainty && fieldSigma ? fieldSigma : fieldMean, fieldSupport, at);
        if (sampled) {
          value = { amount: sampled.amount, unit: field.unit };
          // Said outright. A posterior mean extrapolated into a corner nothing measured looks exactly
          // like one the data supported.
          if (!sampled.supported) value = { amount: sampled.amount, unit: `${field.unit} · outside the constrained region` };
        }
      }
      const source =
        data.kind === "surface" ? scene.surfaces.find((s) => s.surfaceID === data.id)
        : data.kind === "well" ? scene.wells.find((w) => w.wellID === data.id)
        : field;
      lastPick = { kind: data.kind, id: data.id, label: data.label, at, value, evidenceIDs: source?.evidenceIDs ?? [] };
      readout.replaceChildren(el("span", "", describePick(lastPick, scene)));
      for (const id of lastPick.evidenceIDs) {
        const link = el("button", "geo-scene-evidence", id) as HTMLButtonElement;
        link.type = "button";
        link.addEventListener("click", () => context.bus.publish({ kind: "call", callID: id }, context.instanceID));
        readout.append(link);
      }
    });

    /* -------------------------------------------------------------------------------- the loop */

    const fps = el("span", "geo-scene-fps", t("geoscience.measuring"));
    let running = true;
    function draw(): void {
      const position = cameraPosition(camera);
      view.position.set(position.x, position.y, position.z);
      view.lookAt(camera.target.x, camera.target.y, camera.target.z);
      renderer.render(three, view);
    }
    let lastStride = detailFor(camera.distance).fieldStride;
    let lastLevel = volume ? levelFor(camera.distance, volume.levels.length) : 0;
    function frame(now: number): void {
      if (!running) return;
      rate.sample(now);
      const stride = detailFor(camera.distance).fieldStride;
      const level = volume ? levelFor(camera.distance, volume.levels.length) : 0;
      // Rebuilt only when the level of detail actually changes, not every frame.
      if (stride !== lastStride) { lastStride = stride; buildField(); }
      if (level !== lastLevel) { lastLevel = level; buildVolume(); }
      draw();
      /*
       * Said against the target rather than as a bare number, so a reader knows whether it is a
       * problem without having to remember what the requirement was — and distinguishing a rate
       * nobody has measured yet from one the browser is not letting us measure at all.
       */
      const status = rate.status;
      fps.textContent =
        status.kind === "measured" ? t("geoscience.fps", { toFixed: status.fps.toFixed(0) })
        : status.kind === "throttled" ? t("geoscience.notDrawingThisPaneIs")
        : t("geoscience.measuring");
      fps.dataset["under"] = String(status.kind === "measured" && status.fps < 30);
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);

    /* ----------------------------------------------------------------------------------- footer */

    /*
     * The colour legend.
     *
     * "Physical units and color scales are visible" is a requirement, and until this the unit reached
     * a reader only if they clicked something — so a scene nobody clicked was a picture of unlabelled
     * colours. Two scales, kept apart: the property ramp carries a physical unit, the seismic scale
     * carries a display gain and says outright that it is one.
     */
    const legend = el("div", "geo-scene-legend");
    function renderLegend(): void {
      legend.replaceChildren();
      const strip = (stops: LegendStop[], caption: string, format: (v: number) => string): void => {
        if (stops.length === 0) return;
        const row = el("div", "geo-scene-legend-row");
        const bar = el("div", "geo-scene-legend-bar");
        bar.style.background = `linear-gradient(to right, ${stops
          .map((stop) => `rgb(${stop.colour.join(",")})`)
          .join(", ")})`;
        const ends = el("div", "geo-scene-legend-ends");
        ends.append(
          el("span", "", format(stops[0]!.value)),
          el("span", "", format(stops[stops.length - 1]!.value)),
        );
        row.append(el("span", "geo-scene-legend-caption", caption), bar, ends);
        legend.append(row);
      };

      if (field && fieldMean) {
        const values = showPrior && priorMean ? priorMean : showUncertainty && fieldSigma ? fieldSigma : fieldMean;
        const range = showUncertainty && fieldSigma
          ? fieldRange(values, fieldSupport)
          : sharedRange(values, showPrior ? fieldMean : priorMean, fieldSupport);
        if (range) {
          /*
           * The prior's own label when the prior is showing.
           *
           * Composing the posterior's label with "prior mean" produced
           * "Acoustic impedance (posterior mean) — prior mean", which contradicts itself in the one
           * place a reader looks to find out which of the two they are looking at.
           */
          const shown = showPrior && prior ? prior : field;
          /*
           * "Posterior" only where a prior exists to have been updated from.
           *
           * Whatever the manifest supplied under `mean` was labelled "posterior mean" unconditionally,
           * which asserts a Bayesian update on every scene — including the ones that pair no prior at
           * all and where nothing was updated from anything. Where a prior is paired the word is
           * earned; where it is not, this is a mean and says so.
           */
          const what = showPrior
            ? t("geoscience.prior")
            : showUncertainty
              ? t("geoscience.standardDeviation")
              : prior
                ? t("geoscience.posteriorMean")
                : t("geoscience.mean");
          strip(legendStops(range.low, range.high), `${shown.label} — ${what} (${shown.unit})`, (v) => v.toPrecision(4));
          if (fieldSupport) {
            // The grey has to be in the legend or it reads as a dark end of the ramp rather than as
            // "nothing constrained this".
            const swatch = el("span", "geo-scene-legend-swatch");
            const [r, g, b] = rampColour(0, 0, 1, false);
            swatch.style.background = `rgb(${r},${g},${b})`;
            const note = el("div", "geo-scene-legend-row");
            note.append(swatch, el("span", "geo-scene-legend-caption", t("geoscience.outsideTheConstrainedRegion")));
            legend.append(note);
          }
        }
      }
      if (volume) {
        strip(
          amplitudeLegend(gain),
          // Said as a display setting, not as a measurement, because that is what it is.
          t("geoscience.relativeAmplitudeAtGain", { label: volume.label, value: volume.unit ? ` (${volume.unit})` : t("geoscience.noUnitRecorded"), gain }),
          (v) => (v > 0 ? "+" : v < 0 ? "−" : "0"),
        );
      }
    }
    renderLegend();

    const refused = refusedCounts(raw, scene);
    const summary =
      t("geoscience.surfacesWellsFields", { length: scene.surfaces.length, length2: scene.wells.length, length3: scene.fields.length }) +
      `${scene.frame.crs}, ${scene.frame.vertical === "twt_ms" ? t("geoscience.twoWayTime") : t("geoscience.depth")}` +
      `${scene.frame.datum ? `, ${scene.frame.datum}` : t("geoscience.datumNotRecorded")}`;
    footer.append(legend, explodedNote, el("p", "geo-scene-note", summary), fps);
    if (refused.surfaces > 0 || refused.wells > 0 || refused.fields > 0) {
      footer.append(el(
        "p",
        "geo-scene-refused",
        t("geoscience.refusedAsMalformedSurfacesWells", { surfaces: refused.surfaces, wells: refused.wells, fields: refused.fields }) +
        t("geoscience.theyAreNotShownAnd"),
      ));
    }
    for (const limit of limitsOf(scene)) footer.append(el("p", "geo-scene-note", limit));
    footer.append(el("p", "geo-scene-note", scene.source));
    footer.append(bookmarkBar);
    stage.append(el("span", "geo-scene-hint", t("geoscience.dragToOrbitShiftDrag")));

    const resize = (): void => {
      const bounds = stage.getBoundingClientRect();
      if (bounds.width < 1 || bounds.height < 1) return;
      renderer.setSize(bounds.width, bounds.height);
      view.aspect = bounds.width / bounds.height;
      view.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(stage);
    resize();

    release = (): void => {
      running = false;
      observer.disconnect();
      rate.reset();
      for (const { mesh } of surfaceMeshes) {
        (mesh as { geometry: { dispose(): void }; material: { dispose(): void } }).geometry.dispose();
        (mesh as { material: { dispose(): void } }).material.dispose();
      }
      for (const { line } of wellLines) {
        (line as { geometry: { dispose(): void }; material: { dispose(): void } }).geometry.dispose();
        (line as { material: { dispose(): void } }).material.dispose();
      }
      if (volumePoints) {
        (volumePoints as { geometry: { dispose(): void }; material: { dispose(): void } }).geometry.dispose();
        (volumePoints as { material: { dispose(): void } }).material.dispose();
      }
      if (fieldPoints) {
        (fieldPoints as { geometry: { dispose(): void }; material: { dispose(): void } }).geometry.dispose();
        (fieldPoints as { material: { dispose(): void } }).material.dispose();
      }
      outline.geometry.dispose();
      outline.material.dispose();
      renderer.dispose();
    };
  }

  const fail = (error: unknown): void => {
    if (disposed) return;
    root.replaceChildren(el(
      "p",
      "wb-state wb-state-error",
      // Named, because "could not load" leaves a reader unable to tell a network failure from a
      // manifest that promised bytes the artifact host does not have.
      t("geoscience.theSceneCouldNotBe", { value: error instanceof Error ? error.message : String(error) }),
    ));
    root.dataset["ready"] = "error";
  };

  void load().catch(fail);

  return {
    subtitle: () => `${scene.label} · ${scene.frame.crs}`,
    destroy() {
      disposed = true;
      release();
    },
  };
}

/**
 * The panel, as the dock sees it.
 *
 * Registered beside the seismic panel rather than replacing it. A run that published an index-space
 * volume and no scene still opens the old panel and still works; a run that published a scene gets
 * this one. Neither pretends to be the other, which is the whole reason there are two.
 */
export const geoScenePanel: PanelDefinition = {
  type: "geo-scene",
  get name() {
    return t("panel.geoScene");
  },
  // Larger than the volume panel's minimum: a scene with a toolbar, a readout and a limits footer
  // squeezed into 260 pixels is not a smaller scene, it is an unreadable one.
  minWidth: 360,
  minHeight: 300,
  expresses: ["call", "region"],
  mount(body, context) {
    const scenes = context.run?.scenes ?? [];
    if (scenes.length === 0) {
      /*
       * Said precisely, because the three reasons are different work.
       *
       * A run with volumes but no scene has data that was never registered; a run with neither has
       * nothing to show; and a run whose scenes were all refused has a manifest problem. Collapsing
       * them into "no data" would send somebody looking in the wrong place.
       */
      const volumes = context.run?.volumes?.length ?? 0;
      body.append(emptyState(
        volumes > 0
          ? (volumes === 1 ? t("geoscience.thisRunPublishedSeismicVolume", { volumes }) : t("geoscience.thisRunPublishedSeismicVolumes", { volumes })) +
            t("geoscience.registeredSceneAVolumeHas") +
            t("geoscience.carriesOneYetTheSeismic")
          : t("geoscience.thisRunPublishedNoReconstructed"),
      ));
      return { subtitle: () => "no scene" };
    }
    if (scenes.length === 1) return mountGeoScene(body, scenes[0]!, context.run?.sceneManifest, context);

    const toolbar = el("div", "wb-toolbar");
    const picker = el("select", "wb-select") as HTMLSelectElement;
    picker.setAttribute("aria-label", t("geoscience.whichScene"));
    for (const [i, scene] of scenes.entries()) {
      const option = el("option", "", `${scene.label} · r${scene.revision}`) as HTMLOptionElement;
      option.value = String(i);
      picker.append(option);
    }
    const host = el("div", "geo-scene-host");
    toolbar.append(picker);
    body.append(toolbar, host);
    const wanted = Number(context.params["scene"] ?? 0);
    let selected = Number.isInteger(wanted) && wanted >= 0 && wanted < scenes.length ? wanted : 0;
    picker.value = String(selected);
    let handle = mountGeoScene(host, scenes[selected]!, context.run?.sceneManifest, context);
    picker.addEventListener("change", () => {
      handle.destroy?.();
      host.replaceChildren();
      selected = Number(picker.value);
      context.setParams({ ...context.params, scene: selected });
      handle = mountGeoScene(host, scenes[selected]!, context.run?.sceneManifest, context);
    });
    return { subtitle: () => handle.subtitle(), destroy: () => handle.destroy?.() };
  },
};
