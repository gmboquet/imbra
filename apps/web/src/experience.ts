/** Presentation preferences never change routing, authority, or stored message identities. */
export type ExperienceMode = "simple" | "expert";

const KEY = "imbra.app:experience";
type PreferenceStorage = Pick<Storage, "getItem" | "setItem">;

export function readExperienceMode(storage: Pick<Storage, "getItem"> | null): ExperienceMode {
  try {
    return storage?.getItem(KEY) === "expert" ? "expert" : "simple";
  } catch {
    return "simple";
  }
}

export function saveExperienceMode(storage: PreferenceStorage | null, mode: ExperienceMode): boolean {
  try {
    if (!storage) return false;
    storage.setItem(KEY, mode);
    return true;
  } catch {
    return false;
  }
}

export function browserPreferences(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * How much of a run the transcript shows around each message.
 *
 * The transcript carried everything the runtime records — the model choice with its reasoning, the
 * context ledger, evidence reviews, progress lines — under every message, whichever view was chosen,
 * and a person reading a reply had to read past all of it. `standard` keeps the reply and who gave
 * it; `minimal` keeps the reply; `full` is what was shown before. Stored on this device, like the
 * workspace detail.
 */
export type ChatDetail = "minimal" | "standard" | "full";
const DETAIL_KEY = "imbra.app:chat-detail";

export function readChatDetail(storage: Pick<Storage, "getItem"> | null): ChatDetail {
  try {
    const held = storage?.getItem(DETAIL_KEY);
    return held === "minimal" || held === "full" ? held : "standard";
  } catch {
    return "standard";
  }
}

export function saveChatDetail(storage: PreferenceStorage | null, detail: ChatDetail): boolean {
  try {
    if (!storage) return false;
    storage.setItem(DETAIL_KEY, detail);
    return true;
  } catch {
    return false;
  }
}
