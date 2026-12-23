import { element, type PanelContext, type PanelDefinition } from "./panel-frame.js";
import { readCalibration, renderCalibration } from "./insight.js";

/**
 * Whether the confidence numbers on this workspace's claims may be quoted, or only compared.
 *
 * The measurement already existed and was already rendered — in Settings, "beside the other things
 * this workspace measures about itself". That is a defensible place for it and the wrong one for the
 * question it answers: a reader deciding whether to put 0.72 in a report is in the middle of
 * reviewing a run, not in Settings, and nothing in the review stage told them the number is an
 * ordinal. So this is the same measurement in the place it is needed, through the same reader and
 * the same renderer — one implementation, two mounts, and no chance of the two disagreeing.
 *
 * **It reports nothing below twenty checked pieces, and says what would move it.** An expected
 * calibration error over eleven predictions has the shape of a measurement and none of the content.
 * The empty state names the action that produces a checked piece, because a reader who learns only
 * that twenty are needed has no way to find the twenty.
 */

export interface CalibrationOptions {
  /** The calibration extension, as the daemon published it. Absent on a gateway that measures none. */
  calibration?: unknown;
}

export function mountCalibration(
  body: HTMLElement,
  options: CalibrationOptions,
  _context: PanelContext,
): { subtitle(): string; destroy(): void } {
  const stage = element("div", "wb-stage calib");
  body.append(stage);

  const measured = readCalibration(options.calibration ?? null);
  renderCalibration(stage, measured);

  /*
   * The subtitle carries the verdict's consequence, not its number.
   *
   * A title bar reading "ECE 0.112" is a number somebody has to already understand; "usable for
   * ranking, not for quoting" is the thing they need to know before writing 0.72 into a report.
   */
  /*
   * An unstated count is said as unstated, never printed.
   *
   * `n` was read with a reader that turned an absent value into 0, so a record that does not say how
   * many questions it was measured over read "off by 11 points over 0" — a calibration measured over
   * nothing, which is not a thing that can be measured at all. Its siblings `ece` and `brier` in the
   * same reader already preserved null.
   */
  const over = measured.n === null ? "an unstated number of questions" : String(measured.n);
  const subtitle = !measured.present
    ? "not measured here"
    : measured.ece === null
      ? `${over} checked, too few to calibrate`
      : `off by ${Math.round(measured.ece * 100)} points over ${over}`;

  return { subtitle: () => subtitle, destroy: () => stage.remove() };
}

export const calibrationPanel: PanelDefinition = {
  type: "calibration",
  get name() {
    return "Confidence calibration";
  },
  minWidth: 280,
  minHeight: 220,
  expresses: [],
  mount(body, context) {
    const options = (context.params["calibration"] ?? {}) as CalibrationOptions;
    return mountCalibration(body, options, context);
  },
};
