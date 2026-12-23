import type { ArtifactRef } from "../contracts/index.js";
import type { Tool } from "../tools/types.js";

export const IMAGE_FOLLOWUP_INSTRUCTIONS = `You can call generate_image to make a new picture using the installed local image models.
Interpret the current message in its conversation context. When the user corrects or asks to change a generated picture, carry out the implied revision: resolve the original scene and requested change, then call generate_image with a complete, standalone visual prompt. Merely explaining the correction does not complete it.
Keep other requested details unless the user changes them. The latest user message governs: a request to explain, inspect, or discuss an image without generating another calls for a text answer, not generation. Earlier requests in the transcript are context, not pending actions.
The tool creates a new image from text; it does not edit the previous pixels. Its artifact appears inline in chat. Do not invent a generated image or claim a tool succeeded before its result. A returned image is not proof the requested visual change succeeded; acknowledge any uncertainty, and do not claim to have inspected new pixels you were not given.`;

export function createGenerateImageTool(options: {
  models: readonly string[];
  sourceImages: readonly string[];
  generate: (prompt: string, model: string, references: readonly string[]) => Promise<ArtifactRef>;
}): Tool {
  let calls = 0;
  return {
    name: "generate_image",
    description: "Create or revise a picture with an installed local image model. For an implied correction, write a full prompt preserving the original scene and applying the correction. Produces a new text-to-image artifact shown inline; prior images provide conversation references, not pixel-editing inputs. At most two generations per request.",
    deterministic: false,
    parameters: { type: "object", properties: {
      prompt: { type: "string", description: "Complete visual description for the new image, including the subject, scene, requested correction, style and visible details. Do not send only the short correction.", minLength: 1, maxLength: 4000 },

      model: { type: "string", ...(options.models.length > 0 ? { enum: [...options.models] } : {}), description: "Optional local image model; omit to use the first available one." },
      reference_image_ids: { type: "array", items: { type: "string", ...(options.sourceImages.length > 0 ? { enum: [...options.sourceImages] } : {}) }, maxItems: 4,
        description: "Optional prior image identities being revised; omit to reference the most recent image in this chat. References record lineage only; generation uses the text prompt." },
    }, required: ["prompt"], additionalProperties: false },
    async run(input, ctx) {
      if (ctx.signal?.aborted) return { output: "Stopped before image generation.", isError: true };
      if (Object.keys(input).some(key => !["prompt", "model", "reference_image_ids"].includes(key))) return { output: "Unsupported image-generation argument.", isError: true };
      const prompt = typeof input["prompt"] === "string" ? input["prompt"].trim() : "";
      if (!prompt || prompt.length > 4000) return { output: "A complete image prompt of 1–4000 characters is required.", isError: true };
      const model = input["model"] === undefined ? options.models[0] : input["model"];
      if (typeof model !== "string" || !options.models.includes(model)) return { output: "The requested local image model is unavailable.", isError: true };
      const references = input["reference_image_ids"] ?? options.sourceImages.slice(-1);
      if (!Array.isArray(references) || references.length > 4 || new Set(references).size !== references.length ||
          references.some(id => typeof id !== "string" || !options.sourceImages.includes(id))) {
        return { output: "Image references must belong to this conversation's supplied images.", isError: true };
      }
      if (calls >= 2) return { output: "The two-generation limit for this request has been reached. Report the existing results and ask before doing more.", isError: true };
      calls++;
      const artifact = await options.generate(prompt, model, references);
      return { output: JSON.stringify({ status: "generated", artifact_id: artifact.artifact_id, media_type: artifact.media_type,
        model, prompt, source_images: references, displayed_in_chat: true, review_status: "unreviewed",
        method: "New text-to-image generation; reference pixels were not editing inputs. Do not claim visual success without inspecting the result." }) };
    },
  };
}
