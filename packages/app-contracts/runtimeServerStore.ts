import { atom, type ReadableAtom } from "nanostores";
import { getIsDesktopApp } from "./env";
import { isLocalServerUrl } from "core/localOrigins";
import { SERVERS } from "database/config";
import { resolveUserAuthorityServer } from "database/authority/userAuthorityRegistry";

export type RuntimeServerSnapshot = Readonly<{
  currentServer: string;
  userAuthorityRegistry?: Readonly<Record<string, string>>;
}>;

export const DEFAULT_RUNTIME_SERVERS: RuntimeServerSnapshot = Object.freeze({
  currentServer: SERVERS.MAIN,
});

const EXPLICIT_SCHEME_RE = /^[a-zA-Z][a-zA-Z\d+.-]*:/;
const HOST_PORT_RE = /^[a-zA-Z0-9.-]+:\d+(?:[/?#]|$)/;

export function resolveHostToCurrentServer(raw: string): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return;
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (!parsed.hostname || parsed.username || parsed.password) return;
      return parsed.origin;
    } catch {
      return;
    }
  }
  if (
    trimmed.includes("://") ||
    (EXPLICIT_SCHEME_RE.test(trimmed) && !HOST_PORT_RE.test(trimmed))
  ) {
    return;
  }
  const host = trimmed.replace(/^\/+|\/+$/g, "");
  if (!host || /\s/.test(host) || host.includes("@")) return;
  let parsed: URL;
  try {
    parsed = new URL(`https://${host}`);
  } catch {
    return;
  }
  if (!parsed.hostname || parsed.username || parsed.password) return;
  const hostname = parsed.hostname.toLowerCase();
  const local =
    hostname === "nolotus.local" ||
    hostname === "localhost" ||
    hostname === "[::1]" ||
    /^(\d{1,3}\.){3}\d{1,3}$/.test(hostname);
  try {
    return new URL(`${local ? "http" : "https"}://${host}`).origin;
  } catch {
    return;
  }
}

export function resolveDesktopSafeServer(server?: string): string {
  const trimmed = typeof server === "string" ? server.trim() : "";
  return !trimmed || (getIsDesktopApp() && isLocalServerUrl(trimmed)) ? SERVERS.MAIN : trimmed;
}

export function createRuntimeServerStore(initial: Partial<RuntimeServerSnapshot> = DEFAULT_RUNTIME_SERVERS) {
  const $snapshot = atom<RuntimeServerSnapshot>(DEFAULT_RUNTIME_SERVERS);
  let source: RuntimeServerSnapshot | undefined;
  const publish = (next: RuntimeServerSnapshot) => {
    if (next === source) return;
    const current = $snapshot.get();
    const userAuthorityRegistry = next.userAuthorityRegistry === source?.userAuthorityRegistry
      ? current.userAuthorityRegistry : next.userAuthorityRegistry && Object.freeze({ ...next.userAuthorityRegistry });
    source = next;
    if (next.currentServer === current.currentServer &&
        userAuthorityRegistry === current.userAuthorityRegistry) return;
    $snapshot.set(Object.freeze({ currentServer: next.currentServer, userAuthorityRegistry }));
  };
  publish({ ...DEFAULT_RUNTIME_SERVERS, ...initial });
  let serverSnapshot = $snapshot.get();
  const update = (patch: Partial<RuntimeServerSnapshot>) => publish({ ...$snapshot.get(), ...patch });
  return {
    /** Framework-agnostic Nano Stores atom — directly readable/subscribable from CLI, Web, and RN. */
    $snapshot: $snapshot as ReadableAtom<RuntimeServerSnapshot>,
    update,
    getSnapshot: () => $snapshot.get(),
    getServerSnapshot: () => serverSnapshot,
    sealServerSnapshot: () => { serverSnapshot = $snapshot.get(); },
    subscribe: (listener: () => void) => $snapshot.listen(() => listener()),
    getAuthorityHomeServer: (userId: string) => resolveUserAuthorityServer({ ownerUserId: userId, registry: $snapshot.get().userAuthorityRegistry }),
    setAuthorityHomeServer: (userId: string, server: string | null) => {
      const normalizedUserId = typeof userId === "string" ? userId.trim() : "";
      if (!normalizedUserId) return;
      const currentRegistry = $snapshot.get().userAuthorityRegistry;
      const hasExisting = currentRegistry !== undefined && Object.prototype.hasOwnProperty.call(currentRegistry, normalizedUserId);
      const normalizedServer = typeof server === "string" ? server.trim() : "";
      if (normalizedServer) {
        if (hasExisting && currentRegistry[normalizedUserId] === normalizedServer) return;
        const registry = { ...currentRegistry };
        Object.defineProperty(registry, normalizedUserId, { value: normalizedServer, enumerable: true, configurable: true });
        update({ userAuthorityRegistry: registry });
      } else {
        if (!hasExisting) return;
        const registry = { ...currentRegistry };
        delete registry[normalizedUserId];
        update({ userAuthorityRegistry: Object.keys(registry).length > 0 ? registry : undefined });
      }
    },
    clearAuthorityHomes: () => {
      if ($snapshot.get().userAuthorityRegistry) update({ userAuthorityRegistry: undefined });
    },
    addHostToCurrentServer: (host: string) => {
      const currentServer = resolveHostToCurrentServer(host);
      if (currentServer && currentServer !== $snapshot.get().currentServer) update({ currentServer });
    },
  };
}

export type RuntimeServerStore = ReturnType<typeof createRuntimeServerStore>;
