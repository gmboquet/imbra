import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";
import { mountResourcePreview } from "../dist/src/resource-preview.js";
test("preview close restores its initiating control after that control is redrawn", () => {
  const { FakeElement } = installFakeDOM(); globalThis.window = { innerWidth: 1200, innerHeight: 800 };
  const root = new FakeElement("main"), list = new FakeElement("ul"); list.id = "composer-attachments"; root.append(list); root.contains = node => { for (let current = node; current; current = current.parentElement) if (current === root) return true; return false; };
  const trigger = new FakeElement("button"); trigger.textContent = "Fossil"; trigger.setAttribute("aria-label", "Preview fossil.obj"); trigger.isConnected = true; list.append(trigger);
  const preview = mountResourcePreview(root); root.querySelector(".resource-preview-popover").style.setProperty = () => {};
  document.activeElement = root; let destroyed = 0; preview.show("Fossil", () => ({ destroy() { destroyed++; } }), trigger);
  const replacement = new FakeElement("button"); replacement.textContent = "Fossil"; replacement.setAttribute("aria-label", "Preview fossil.obj"); replacement.isConnected = true; trigger.isConnected = false; list.replaceChildren(replacement);
  preview.close(); assert.equal(document.activeElement, replacement); assert.equal(destroyed, 1); preview.destroy(); assert.equal(destroyed, 1);
});
