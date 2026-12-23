import { homedir } from "node:os";
import { join } from "node:path";

export function globalConfigPath(home: string = homedir()): string {
  return join(home, ".config", "imbra-gateway", "config.json");
}
