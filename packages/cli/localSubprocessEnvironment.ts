import { getDefaultEnvironment } from "@modelcontextprotocol/client/stdio";

const HOST_ENV_ALLOWLIST = [
  "HOME", "LOGNAME", "PATH", "SHELL", "TERM", "USER",
  "TMPDIR", "LANG", "LC_ALL", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_RUNTIME_DIR",
  "DISPLAY", "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS", "NO_PROXY", "no_proxy",
  "SSL_CERT_FILE", "SSL_CERT_DIR",
] as const;
const PROXY_KEYS = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"] as const;

/** Only known operational variables; never copy arbitrary variables or prefixes. */
export function localSubprocessEnvironment(): Record<string, string> {
  const env = getDefaultEnvironment(); // Includes platform-specific basics on Windows.
  for (const key of HOST_ENV_ALLOWLIST) {
    const value = process.env[key];
    if (value !== undefined && !value.startsWith("()")) env[key] = value;
  }
  for (const key of PROXY_KEYS) {
    const value = process.env[key];
    if (!value) continue;
    // Proxies can carry credentials in userinfo or parameters. Inherit only
    // plain endpoints, including conventional scheme-less host:port values.
    try {
      const endpoint = new URL(value.includes("://") ? value : `http://${value}`);
      if (endpoint.hostname && !endpoint.username && !endpoint.password &&
        !endpoint.search && !endpoint.hash && (endpoint.pathname === "" || endpoint.pathname === "/")) env[key] = value;
    } catch { /* A malformed proxy endpoint is not safe to inherit. */ }
  }
  return env;
}
