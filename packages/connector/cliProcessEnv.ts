import { execFileSync } from "node:child_process";

type ProxyEnv = {
  HTTP_PROXY?: string;
  HTTPS_PROXY?: string;
  ALL_PROXY?: string;
  NO_PROXY?: string;
  http_proxy?: string;
  https_proxy?: string;
  all_proxy?: string;
  no_proxy?: string;
};

/**
 * Parses `scutil --proxy` output into standard proxy environment variables.
 * Handles macOS nested `ExceptionsList : <array> { 0 : *.local ... }` blocks
 * without leaking `<array> {` into `NO_PROXY`.
 */
export function parseMacScutilProxyOutput(raw: string): ProxyEnv {
  const values = new Map<string, string>();
  const exceptions: string[] = [];
  let inExceptionsArray = false;

  for (const line of raw.split(/\r?\n/)) {
    if (inExceptionsArray) {
      if (/^\s*\}\s*$/.test(line)) {
        inExceptionsArray = false;
        continue;
      }
      const itemMatch = line.match(/^\s*\d+\s*:\s*(.+?)\s*$/);
      if (itemMatch) {
        const entry = itemMatch[1].replace(/^"|"$/g, "").trim();
        if (entry) exceptions.push(entry);
      }
      continue;
    }

    if (/^\s*ExceptionsList\s*:\s*<array>\s*\{\s*$/.test(line)) {
      inExceptionsArray = true;
      continue;
    }

    const match = line.match(/^\s*([A-Za-z0-9_]+)\s*:\s*(.+?)\s*$/);
    if (!match) continue;
    const value = match[2].replace(/^"|"$/g, "").trim();
    if (value.startsWith("<array>") || value.startsWith("<dictionary>")) continue;
    values.set(match[1], value);
  }

  const httpEnabled = values.get("HTTPEnable") === "1";
  const httpsEnabled = values.get("HTTPSEnable") === "1";
  const httpHost = values.get("HTTPProxy")?.trim();
  const httpsHost = values.get("HTTPSProxy")?.trim();
  const httpPort = values.get("HTTPPort")?.trim();
  const httpsPort = values.get("HTTPSPort")?.trim();
  const noProxy = exceptions.length > 0 ? exceptions.join(",") : values.get("ExceptionsList")?.trim();

  const formatProxyUrl = (host?: string, port?: string): string => {
    if (!host || !port) return "";
    if (/[\s\u0000-\u001f\u007f/@?#]/.test(host)) return "";
    if (!/^\d+$/.test(port)) return "";
    const portNum = Number(port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return "";
    const formattedHost =
      host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
    return `http://${formattedHost}:${portNum}`;
  };

  const httpProxy = httpEnabled ? formatProxyUrl(httpHost, httpPort) : "";
  const httpsProxy = httpsEnabled ? formatProxyUrl(httpsHost, httpsPort) : "";
  const allProxy = httpsProxy || httpProxy;

  return {
    ...(httpProxy ? { HTTP_PROXY: httpProxy, http_proxy: httpProxy } : {}),
    ...(httpsProxy ? { HTTPS_PROXY: httpsProxy, https_proxy: httpsProxy } : {}),
    ...(allProxy ? { ALL_PROXY: allProxy, all_proxy: allProxy } : {}),
    ...(noProxy ? { NO_PROXY: noProxy, no_proxy: noProxy } : {}),
  };
}

function readMacSystemProxyEnv(): ProxyEnv {
  if (process.platform !== "darwin") return {};

  try {
    const raw = String(
      execFileSync("scutil", ["--proxy"], { encoding: "utf8", timeout: 2_000 }) || "",
    );
    return parseMacScutilProxyOutput(raw);
  } catch {
    return {};
  }
}

function normalizeProxyEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const explicitHttp = env.HTTP_PROXY?.trim() || env.http_proxy?.trim() || "";
  const explicitHttps = env.HTTPS_PROXY?.trim() || env.https_proxy?.trim() || "";
  const explicitAll = env.ALL_PROXY?.trim() || env.all_proxy?.trim() || "";
  const explicitNoProxy = env.NO_PROXY?.trim() || env.no_proxy?.trim() || "";
  const fallback = explicitHttp || explicitHttps || explicitAll ? {} : readMacSystemProxyEnv();

  const httpProxy = explicitHttp || fallback.HTTP_PROXY || fallback.http_proxy || "";
  const httpsProxy = explicitHttps || fallback.HTTPS_PROXY || fallback.https_proxy || httpProxy;
  const allProxy = explicitAll || fallback.ALL_PROXY || fallback.all_proxy || httpsProxy || httpProxy;
  const noProxy = explicitNoProxy || fallback.NO_PROXY || fallback.no_proxy || "";

  return {
    ...env,
    ...(httpProxy ? { HTTP_PROXY: httpProxy, http_proxy: httpProxy } : {}),
    ...(httpsProxy ? { HTTPS_PROXY: httpsProxy, https_proxy: httpsProxy } : {}),
    ...(allProxy ? { ALL_PROXY: allProxy, all_proxy: allProxy } : {}),
    ...(noProxy ? { NO_PROXY: noProxy, no_proxy: noProxy } : {}),
  };
}

/** Enhanced process env for CLI spawn / binary probes (GUI PATH on macOS). */
export function buildCliProcessEnv(extraEnv?: Record<string, string | undefined>) {
  const baseEnv: Record<string, string | undefined> = {
    ...process.env,
    ...extraEnv,
    NO_COLOR: "1",
  };

  // Enhance PATH on macOS so GUI-launched app can find brew/local tools
  if (process.platform === "darwin") {
    const home = baseEnv.HOME || "";
    const defaultMacPaths = [
      ...(home ? [`${home}/.local/bin`] : []),
      "/opt/homebrew/bin",
      "/opt/homebrew/sbin",
      "/usr/local/bin",
      "/usr/local/sbin",
      ...(home
        ? [
            `${home}/.bun/bin`,
            `${home}/Library/pnpm`,
            `${home}/.npm-global/bin`,
            `${home}/bin`,
          ]
        : []),
    ];
    const existingPath = baseEnv.PATH || "/usr/bin:/bin:/usr/sbin:/sbin";
    const paths = existingPath.split(":");
    for (const p of defaultMacPaths) {
      if (p && !paths.includes(p)) {
        paths.unshift(p); // Put brew/local paths at the front
      }
    }
    baseEnv.PATH = paths.join(":");
  }

  // User-level CLI install locations are missing from login-launched processes: a connector started
  // from a login session gets `PATH=/usr/local/bin:/usr/bin`, so it cannot see `~/.local/bin/agy` —
  // its capability scan then reports no `agy-cli` and the machine looks incompatible with those
  // agents. macOS already prepends its own set above; on other platforms append the same user dirs
  // while preserving the caller's PATH order.
  if (baseEnv.HOME) {
    const delimiter = process.platform === "win32" ? ";" : ":";
    const homeBins = process.platform === "darwin"
      ? [`${baseEnv.HOME}/.opencode/bin`]
      : [`${baseEnv.HOME}/.local/bin`, `${baseEnv.HOME}/.bun/bin`, `${baseEnv.HOME}/.opencode/bin`];
    const paths = (baseEnv.PATH || "").split(delimiter);
    for (const homeBin of homeBins) {
      if (!paths.includes(homeBin)) paths.push(homeBin);
    }
    baseEnv.PATH = paths.filter(Boolean).join(delimiter);
  }

  return Object.fromEntries(
    Object.entries(normalizeProxyEnv(baseEnv)).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string"
    )
  );
}
