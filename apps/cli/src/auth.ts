export interface SecureCredentialStore {
  get(service: string): Promise<string | null>;
  set(service: string, secret: string): Promise<void>;
  clear(service: string): Promise<void>;
}

export interface DeviceAuthorization {
  device_code: string;
  user_code: string;
  verification_uri: string;
  expires_in: number;
  interval: number;
}

export interface DeviceAuthorizationResult {
  state: "pending" | "authorized" | "denied" | "expired";
  access_token?: string;
}

export interface DeviceAuthorizationClient {
  startDeviceAuthorization(): Promise<DeviceAuthorization>;
  pollDeviceAuthorization(deviceCode: string): Promise<DeviceAuthorizationResult>;
}

export class AuthenticationError extends Error {}

export class DeviceAuthenticator {
  private readonly client: DeviceAuthorizationClient;
  private readonly store: SecureCredentialStore;
  private readonly service: string;
  private readonly wait: (milliseconds: number, signal?: AbortSignal) => Promise<void>;

  constructor(
    client: DeviceAuthorizationClient,
    store: SecureCredentialStore,
    {
      service = "imbra.app.cli",
      wait = async (milliseconds, signal) => {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, milliseconds);
          signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
          }, { once: true });
        });
      },
    }: {
      service?: string;
      wait?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
    } = {},
  ) {
    this.client = client;
    this.store = store;
    this.service = service;
    this.wait = wait;
  }

  async login(
    prompt: (authorization: DeviceAuthorization) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const authorization = await this.client.startDeviceAuthorization();
    if (
      authorization.expires_in <= 0 ||
      authorization.interval <= 0 ||
      !authorization.verification_uri.startsWith("https://")
    ) {
      throw new AuthenticationError("Gateway returned an invalid device authorization.");
    }
    prompt(authorization);
    const deadline = Date.now() + authorization.expires_in * 1000;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const result = await this.client.pollDeviceAuthorization(authorization.device_code);
      if (result.state === "authorized") {
        if (!result.access_token) {
          throw new AuthenticationError("Authorized response omitted its access token.");
        }
        await this.store.set(this.service, result.access_token);
        return;
      }
      if (result.state === "denied") throw new AuthenticationError("Device authorization was denied.");
      if (result.state === "expired") throw new AuthenticationError("Device authorization expired.");
      await this.wait(Math.min(authorization.interval * 1000, 10_000), signal);
    }
    throw new AuthenticationError("Device authorization expired.");
  }

  token(): Promise<string | null> {
    return this.store.get(this.service);
  }

  logout(): Promise<void> {
    return this.store.clear(this.service);
  }
}

export class MemoryCredentialStore implements SecureCredentialStore {
  private readonly values = new Map<string, string>();

  async get(service: string): Promise<string | null> {
    return this.values.get(service) ?? null;
  }

  async set(service: string, secret: string): Promise<void> {
    this.values.set(service, secret);
  }

  async clear(service: string): Promise<void> {
    this.values.delete(service);
  }
}
