import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();

const { followStream } = await import("../dist/src/stream-follow.js");
const { artifactPicture } = await import("../dist/src/artifact-picture.js");
const { sameElement } = await import("../dist/src/dom-patch.js");

/*
 * The chat stays where the reader left it across its ten-second redraws.
 *
 * Live: a reply carrying a picture was rebuilt on every refresh with its picture still loading, the
 * transcript shrank by 181 pixels, the view was clamped up to the person's own message, and the picture
 * then arrived below the fold — so the chat kept scrolling up to "my input" instead of staying down.
 */

/** A scrolling box with no layout: content height is set by the test, and scrollTop clamps like a browser. */
function box({ content, visible }) {
  const listeners = [];
  let top = 0;
  const stream = {
    content, clientHeight: visible, children: [],
    get scrollHeight() { return Math.max(this.content, this.clientHeight); },
    get scrollTop() { return top; },
    set scrollTop(value) { top = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight)); },
    addEventListener(type, run) { if (type === "scroll") listeners.push(run); },
    /** What the browser does when the reader scrolls. */
    scrollBy(delta) { this.scrollTop = top + delta; for (const run of listeners) run(); },
  };
  return stream;
}

test("a reader at the bottom stays at the bottom even when content grows after the redraw", () => {
  const stream = box({ content: 870, visible: 674 });
  stream.scrollTop = 196;
  const follower = followStream(stream, 48);

  const held = follower.hold();
  stream.content = 689; // the reply is rebuilt with its picture still loading
  stream.scrollTop = stream.scrollTop; // the browser clamps
  follower.settle(held);
  assert.equal(stream.scrollTop, 15);

  stream.content = 870; // the picture arrives; no scroll event, because the reader did nothing
  const next = follower.hold();
  assert.equal(next.following, true, "growth under a follower was read as the reader scrolling away");
  follower.settle(next);
  assert.equal(stream.scrollTop, 196, "the reader was left looking at the top of the conversation");
});

test("a reader who scrolled up is put back exactly where they were, whatever the redraw did", () => {
  const stream = box({ content: 2000, visible: 600 });
  stream.scrollTop = 1400;
  const follower = followStream(stream, 48);
  stream.scrollBy(-500);
  assert.equal(follower.hold().following, false);

  const held = follower.hold();
  stream.scrollTop = 15; // a redraw that disturbed the position
  follower.settle(held);
  assert.equal(stream.scrollTop, 900);
});

test("sending a message follows the conversation again", () => {
  const stream = box({ content: 2000, visible: 600 });
  const follower = followStream(stream, 48);
  stream.scrollBy(300);
  assert.equal(follower.hold().following, false);
  follower.follow();
  assert.equal(stream.scrollTop, 1400);
  assert.equal(follower.hold().following, true);
});

test("a picture that has loaded is drawn at once when the chat redraws, so the reply is not rebuilt", async () => {
  const realFetch = globalThis.fetch;
  const realReader = globalThis.FileReader;
  globalThis.fetch = async () => ({
    ok: true, headers: { get: () => "image/png" },
    body: { getReader: () => { let sent = false; return { read: async () => (sent ? { done: true } : (sent = true, { done: false, value: new Uint8Array([137, 80, 78, 71]) })), cancel: async () => {} }; } },
  });
  globalThis.FileReader = class { readAsDataURL() { this.result = "data:image/png;base64,iVBORw=="; queueMicrotask(() => this.onload?.()); } };
  try {
    const href = "http://127.0.0.1:8732/v1/artifacts/dolphin";
    const first = artifactPicture(href, "dolphin.png");
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
    // Found rather than counted: the card's shape is the panel's business, and an assertion that
    // walks it by index fails the next time a wrapper is added without the invariant having moved.
    const imageIn = (card) => card.querySelector("img");
    assert.equal(imageIn(first).src, "data:image/png;base64,iVBORw==");

    const redrawn = artifactPicture(href, "dolphin.png");
    assert.equal(imageIn(redrawn).src, "data:image/png;base64,iVBORw==", "the redrawn picture waited for a load it already had");
    assert.equal(sameElement(first, redrawn), true, "a loaded picture never matched its own redraw, so the reply was replaced");
  } finally {
    globalThis.fetch = realFetch;
    globalThis.FileReader = realReader;
  }
});
