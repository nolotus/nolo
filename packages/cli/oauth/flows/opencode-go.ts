import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const OPENCODE_GO_PROVIDER = "opencode-go" as const;
export const OPENCODE_GO_ENDPOINT = "https://opencode.ai/zen/go/v1" as const;

export const DEFAULT_OPENCODE_AUTH_PATH = join(
  homedir(),
  ".local",
  "share",
  "opencode",
  "auth.json"
);

type OpenCodeAuthFile = {
  [provider: string]: {
    type: "api" | "oauth";
    key?: string;
    access?: string;
    refresh?: string;
  };
};

export function readOpenCodeGoKeyFromAuthFile(
  path: string = DEFAULT_OPENCODE_AUTH_PATH
): string | undefined {
  try {
    const raw = readFileSync(path, "utf8");
    const parsed = JSON.parse(raw) as OpenCodeAuthFile;
    return parsed?.["opencode-go"]?.key?.trim();
  } catch {
    return undefined;
  }
}

/**
 * OpenCode Go uses a provider-specific model prefix in the UI (e.g. "opencode-go/glm-5.2")
 * but the HTTP endpoint expects the bare model name ("glm-5.2").
 */
export function normalizeOpenCodeGoModel(model: string): string {
  return model.replace(/^opencode-go\//, "");
}
