/**
 * The key a shortcut is held with here.
 *
 * Command on a Mac and Control elsewhere — not either, everywhere. Control+B in a macOS text field
 * moves the caret back one character, and the workspace took it: typing in the composer and pressing
 * it hid the chat list, saved that, and swallowed the keystroke the person meant. The dock's commands
 * made the same choice separately, so the rule lives here once.
 */
export function isMacPlatform(): boolean {
  const nav = typeof navigator === "undefined" ? null : navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav?.userAgentData?.platform ?? nav?.platform ?? nav?.userAgent ?? "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

export function holdsShortcutKey(event: Pick<KeyboardEvent, "metaKey" | "ctrlKey">, mac: boolean): boolean {
  return mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}
