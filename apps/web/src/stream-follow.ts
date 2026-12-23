/**
 * A transcript that stays at the bottom for a reader who is there, and still for one who is not.
 *
 * The chat is redrawn from the workbench every ten seconds. Whether the reader was following was
 * measured at each redraw, and the reader's place was only put back for a follower — so anything that
 * grew the transcript after a redraw broke it. A reply carrying a picture was rebuilt with the picture
 * still loading, 181 pixels shorter; the view was clamped up to the person's own message; the picture
 * then arrived below the fold, and the next redraw measured a reader who had "scrolled away" and left
 * them there. Watched in the running app, every ten seconds.
 *
 * So following is tracked from the reader's own scrolling, content that grows under a follower keeps
 * them at the bottom, and a reader who has scrolled up is put back exactly where they were.
 */

export interface FollowedStream {
  scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly children: ArrayLike<Element>;
  addEventListener(type: "scroll", listener: () => void, options?: AddEventListenerOptions): void;
}

export interface HeldPlace { following: boolean; top: number }

export function followStream(stream: FollowedStream, within: number) {
  const atBottom = (): boolean => stream.scrollHeight - stream.clientHeight - stream.scrollTop < within;
  let following = atBottom();
  stream.addEventListener("scroll", () => { following = atBottom(); }, { passive: true });
  const resized = typeof ResizeObserver === "function"
    ? new ResizeObserver(() => { if (following) stream.scrollTop = stream.scrollHeight; })
    : null;
  return {
    /** Before a redraw: where the reader is. */
    hold(): HeldPlace {
      return { following, top: stream.scrollTop };
    },
    /** After a redraw: back to the bottom for a follower, back to the same place for anyone else. */
    settle(held: HeldPlace): void {
      stream.scrollTop = held.following ? stream.scrollHeight : held.top;
      following = held.following || atBottom();
      if (resized) for (const child of Array.from(stream.children)) resized.observe(child);
    },
    /** The reader asked for the newest message, by sending one or opening a conversation. */
    follow(): void {
      following = true;
      stream.scrollTop = stream.scrollHeight;
    },
  };
}
