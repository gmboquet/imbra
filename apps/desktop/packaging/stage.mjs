import { stageWebAssets } from "../../../tools/web-assets.mjs";

/** The native shell embeds the same gateway-backed client served by the web release. */
export function stageProduction(root) {
  return stageWebAssets(root, "production");
}
