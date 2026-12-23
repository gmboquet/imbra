import assert from "node:assert/strict";

export const projectNodes = (node) => [node, ...(node.children ?? []).flatMap(projectNodes)];
export function answerProjectQuestion(body, text) {
  const form = projectNodes(body).find((node) => node.getAttribute?.("role") === "dialog");
  assert.ok(form, "project action must open a visible inline dialog");
  const field = projectNodes(form).find((node) => ["input", "textarea"].includes(node.tagName));
  assert.ok(field, "dialog has an editable field");
  field.value = text;
  field.dispatch("input");
  form.dispatch("submit");
  return { form, field };
}
