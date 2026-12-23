import { decodeApprovalMode, decodeModelChoice, encodeModelChoice } from "./chat-policy.js";

export interface AppPreferences {
  lowBandwidth: boolean;
  reducedMotion: boolean;
  highContrast: boolean;
  /**
   * The interface language: `system` to follow the operating system, or a locale code somebody chose.
   *
   * Called `locale` before, and defaulting to "en". Every other preference saved the whole object, so
   * "en" was written for everybody who changed any setting and meant nothing about English; a stored
   * "en" is therefore read as "follow the system", and only a stored other language as a choice.
   */
  language: string;
  /**
   * What a new conversation uses when it has not chosen for itself.
   *
   * Encoded the way `chat-policy.ts` encodes it, and stored as a string rather than a parsed choice so
   * that an unreadable value degrades to the default instead of taking the whole preference file with
   * it. A conversation may override either of these; see `resolvePolicy`.
   */
  defaultModel: string;
  defaultApprovalMode: string;
  /** Empty follows the runtime default; a question may override it once. */
  defaultExecutionProfile: string;
}

const DEFAULTS: AppPreferences = {
  lowBandwidth: false,
  reducedMotion: false,
  highContrast: false,
  language: "system",
  // Cheapest, because every other default costs whatever it costs on every question whether or not
  // the question needed it. The runtime orders only the models qualified for the objective, so this
  // is not "the weakest model" — see chat-policy.ts.
  defaultModel: "cheapest",
  // Asking, because a default that stops asking is a default nobody chose.
  defaultApprovalMode: "manual",
  defaultExecutionProfile: "",
};

export function decodePreferences(value: unknown): AppPreferences {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { ...DEFAULTS };
  const source = value as Record<string, unknown>;
  const tag = (value: unknown): value is string =>
    typeof value === "string" && value.length <= 35 && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(value);
  const language =
    source.language === "system" || tag(source.language)
      ? source.language
      : tag(source.locale) && source.locale !== "en"
        ? source.locale
        : DEFAULTS.language;
  return {
    lowBandwidth: source.lowBandwidth === true,
    reducedMotion: source.reducedMotion === true,
    highContrast: source.highContrast === true,
    language,
    // Normalised through the policy codecs, so a value that cannot be read becomes the default here
    // rather than travelling onward and being refused by the daemon as a model name.
    defaultModel: encodeModelChoice(decodeModelChoice(source.defaultModel)),
    defaultApprovalMode: decodeApprovalMode(source.defaultApprovalMode),
    defaultExecutionProfile: typeof source.defaultExecutionProfile === "string" && /^[a-z][a-z0-9_-]{0,63}$/.test(source.defaultExecutionProfile) ? source.defaultExecutionProfile : "",
  };
}

export const PREFERENCES_KEY = "imbra.app.preferences";

export class PreferenceStore {
  private readonly storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  private readonly key: string;

  constructor(storage: Pick<Storage, "getItem" | "setItem" | "removeItem">, key = PREFERENCES_KEY) {
    this.storage = storage;
    this.key = key;
  }

  load(): AppPreferences {
    try {
      const encoded = this.storage.getItem(this.key);
      if (!encoded) return { ...DEFAULTS };
      return decodePreferences(JSON.parse(encoded));
    } catch {
      return { ...DEFAULTS };
    }
  }

  save(preferences: AppPreferences): void {
    const encoded = JSON.stringify(decodePreferences(preferences));
    this.storage.setItem(this.key, encoded);
    // Some storage adapters absorb quota and privacy errors. A language change can
    // reload the whole app, so never treat a refused write as a successful one.
    if (this.storage.getItem(this.key) !== encoded) throw new Error("Preference was not stored.");
  }

  clear(): void {
    this.storage.removeItem(this.key);
  }
}
