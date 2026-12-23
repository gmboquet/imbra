import { type CameraState, type ScenePoint } from "./geo-scene-view.js";
import type { GeoScene } from "./geo-scene-data.js";

/**
 * The three decisive visual sequences, as camera and visibility over time.
 *
 * §8.2 names them: *from observation to subsurface*, *what the data constrain*, and *what new
 * evidence changes*. They are specified there as film, but they are not a film problem — each one is
 * a claim about the reconstruction that has to hold in the live workbench first, because the plan
 * requires the main demonstration to be actual GUI interaction and the exported frames to match the
 * native geometry.
 *
 * So a sequence is data, not a recording: a list of steps, each with a camera, what is visible, and
 * one sentence saying what the step is for. That makes three things possible that a video cannot do.
 * It can be replayed against a *changed* reconstruction and reveal that the geometry moved. Its
 * frames can be exported and compared against the interactive view for parity. And every step names
 * the artifacts it reveals, so a reader can ask what a shot is showing them and get an answer.
 *
 * **The second sequence holds its camera still on purpose.** "Hold the camera fixed while comparing
 * prior, posterior mean and uncertainty" is the requirement, and it is a scientific one rather than a
 * stylistic one: a camera that moves between two states invites the eye to attribute the difference
 * to the move. Nothing here may quietly add a drift to make that shot livelier.
 */

export class SceneSequenceError extends Error {}

/** What a step shows. Absent means "leave as it is", which is different from "turn off". */
export interface StepState {
  /** Named interpretation, or null for all of them. Absent leaves the current choice alone. */
  alternative?: string | null;
  uncertainty?: boolean;
  prior?: boolean;
  /** 0 to 1 along the cut axis. */
  cut?: number;
  exploded?: number;
  /** Surface ids to reveal. Absent leaves visibility alone; `[]` hides every surface. */
  surfaces?: readonly string[];
  wells?: boolean;
  volume?: boolean;
  field?: boolean;
}

export interface SequenceStep {
  /** What this step is for, in one sentence, shown to the reader while it plays. */
  says: string;
  camera: CameraState;
  state: StepState;
  /** Seconds to reach this step from the previous one. Zero is a cut. */
  seconds: number;
  /** Artifacts this step reveals, so "what am I looking at" has an answer. */
  revealsEvidence: readonly string[];
}

export interface SceneSequence {
  sequenceID: string;
  label: string;
  /** Which requirement this sequence exists to satisfy, quoted from the plan. */
  requirement: string;
  steps: readonly SequenceStep[];
  /**
   * Whether the camera is allowed to move during this sequence.
   *
   * False for the comparison sequence, and enforced rather than merely intended — see
   * `cameraHeldStill`. A held camera that drifts is not a smaller version of a held camera.
   */
  cameraMayMove: boolean;
}

const at = (azimuth: number, elevation: number, distance: number, target: ScenePoint = { x: 0, y: 0, z: 0 }): CameraState =>
  ({ azimuth, elevation, distance, target });

/**
 * Build the three sequences for a scene.
 *
 * Built from the scene rather than written down, so a sequence names the surfaces this reconstruction
 * actually has. A hard-coded shot list would keep revealing "Top reservoir" after somebody renamed it,
 * and would reveal nothing at all on a scene with different geology.
 */
export function sequencesFor(scene: GeoScene): SceneSequence[] {
  const horizons = scene.surfaces.filter((s) => s.kind === "horizon").map((s) => s.surfaceID);
  const faults = scene.surfaces.filter((s) => s.kind === "fault").map((s) => s.surfaceID);
  const evidence = (ids: readonly string[]): string[] =>
    scene.surfaces.filter((s) => ids.includes(s.surfaceID)).flatMap((s) => [...s.evidenceIDs]);
  const wellEvidence = scene.wells.flatMap((w) => [...w.evidenceIDs]);
  const volumeEvidence = scene.volumes.flatMap((v) => [...v.evidenceIDs]);
  const fieldEvidence = scene.fields.flatMap((f) => [...f.evidenceIDs]);

  return [
    {
      sequenceID: "observation-to-subsurface",
      label: "From observation to subsurface",
      requirement:
        "Start with the located survey, reveal real seismic, then construct fault/horizon surfaces " +
        "and well intersections in the same frame. Each revealed object corresponds to an actual " +
        "admitted artifact.",
      cameraMayMove: true,
      steps: [
        {
          says: "The survey, where it is. Nothing is interpreted yet.",
          camera: at(Math.PI * 0.25, Math.PI * 0.42, 3.4),
          state: { surfaces: [], wells: false, volume: false, field: false, exploded: 0, cut: 1 },
          seconds: 0,
          revealsEvidence: [],
        },
        {
          says: "The recorded amplitudes, cut through the middle of the survey.",
          camera: at(Math.PI * 0.3, Math.PI * 0.2, 2.6),
          state: { volume: true, cut: 0.5 },
          seconds: 3,
          revealsEvidence: volumeEvidence,
        },
        {
          says: "The horizons picked from it.",
          camera: at(Math.PI * 0.42, Math.PI * 0.16, 2.2),
          state: { surfaces: horizons },
          seconds: 3,
          revealsEvidence: evidence(horizons),
        },
        {
          says: "The fault that bounds them, and the wells that tie the picks to rock.",
          camera: at(Math.PI * 0.55, Math.PI * 0.12, 1.9),
          state: { surfaces: [...horizons, ...faults], wells: true },
          seconds: 3,
          revealsEvidence: [...evidence(faults), ...wellEvidence],
        },
      ],
    },
    {
      sequenceID: "what-the-data-constrain",
      label: "What the data constrain",
      requirement:
        "Hold the camera fixed while comparing prior, posterior mean and uncertainty. Cut through " +
        "the same location to show measured and predicted seismic with residuals.",
      // The camera is held. A move between two states invites the eye to attribute the difference to
      // the move, which is the one thing this comparison must not do.
      cameraMayMove: false,
      steps: [
        {
          says: "The prior: what was believed before this survey was inverted.",
          camera: at(Math.PI * 0.35, Math.PI * 0.15, 2.0),
          state: { field: true, prior: true, uncertainty: false, volume: false, cut: 0.5 },
          seconds: 0,
          revealsEvidence: fieldEvidence,
        },
        {
          says: "The posterior: the same field after the data.",
          camera: at(Math.PI * 0.35, Math.PI * 0.15, 2.0),
          state: { prior: false, uncertainty: false },
          seconds: 2,
          revealsEvidence: fieldEvidence,
        },
        {
          says: "What is left uncertain — and where nothing constrained it at all.",
          camera: at(Math.PI * 0.35, Math.PI * 0.15, 2.0),
          state: { uncertainty: true },
          seconds: 2,
          revealsEvidence: fieldEvidence,
        },
      ],
    },
    {
      sequenceID: "what-new-evidence-changes",
      label: "What new evidence changes",
      requirement:
        "Introduce D1, show real execution, then compare the updated reconstruction and investment " +
        "policy. Highlight the region affected by the new evidence and explain the remaining " +
        "uncertainty.",
      cameraMayMove: true,
      steps: [
        {
          says: "The reconstruction as it stood before the new measurement.",
          camera: at(Math.PI * 0.3, Math.PI * 0.18, 2.2),
          state: { surfaces: [...horizons, ...faults], wells: true, field: true, uncertainty: false, prior: false },
          seconds: 0,
          revealsEvidence: fieldEvidence,
        },
        {
          says: "The well the new evidence came from.",
          camera: at(Math.PI * 0.48, Math.PI * 0.1, 1.4),
          state: { wells: true },
          seconds: 3,
          revealsEvidence: wellEvidence,
        },
        {
          says: "Where the update moved the answer, and where it did not.",
          camera: at(Math.PI * 0.3, Math.PI * 0.18, 2.2),
          state: { uncertainty: true },
          seconds: 3,
          revealsEvidence: fieldEvidence,
        },
      ],
    },
  ];
}

/**
 * Whether a sequence that promised a fixed camera actually keeps one.
 *
 * Checked rather than trusted. The comparison shot's whole argument is that only the field changed
 * between frames, and a sequence whose camera drifts by a degree makes that argument false while
 * still looking correct — which is precisely the kind of error a reviewer cannot catch by watching.
 */
export function cameraHeldStill(sequence: SceneSequence): boolean {
  if (sequence.cameraMayMove) return true;
  const first = sequence.steps[0]?.camera;
  if (!first) return true;
  return sequence.steps.every((step) =>
    step.camera.azimuth === first.azimuth &&
    step.camera.elevation === first.elevation &&
    step.camera.distance === first.distance &&
    step.camera.target.x === first.target.x &&
    step.camera.target.y === first.target.y &&
    step.camera.target.z === first.target.z,
  );
}

/** How long a sequence runs, which is what a shot list needs and what an editor will ask for. */
export function sequenceSeconds(sequence: SceneSequence): number {
  return sequence.steps.reduce((total, step) => total + step.seconds, 0);
}

/**
 * The state at a step, folded forward from the ones before it.
 *
 * A step says only what it changes, so reading step three has to accumulate. Written as a fold rather
 * than left to the caller because the alternative is every consumer reimplementing it — and the
 * export path and the live player must agree exactly, or the frames a film uses are not the frames
 * the workbench showed.
 */
export function stateAt(sequence: SceneSequence, index: number): StepState {
  const folded: StepState = {};
  for (const step of sequence.steps.slice(0, index + 1)) Object.assign(folded, step.state);
  return folded;
}

/**
 * Whether a sequence still describes this scene.
 *
 * A sequence names surfaces by id. Reconstruct the geology and those ids may be gone — and replaying
 * the sequence anyway would produce a shot list that silently reveals less than it says it does. The
 * missing ids are returned rather than a boolean, because "which three faults vanished" is the
 * question somebody will actually have.
 */
export function staleAgainst(sequence: SceneSequence, scene: GeoScene): string[] {
  const known = new Set(scene.surfaces.map((s) => s.surfaceID));
  const named = new Set<string>();
  for (const step of sequence.steps) for (const id of step.state.surfaces ?? []) named.add(id);
  return [...named].filter((id) => !known.has(id)).sort();
}
