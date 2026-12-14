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

export function resolveHostToCurrentServer(raw: string): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return;
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    try { return new URL(trimmed).origin; } catch { return; }
  }
  const host = trimmed.replace(/^\/+|\/+$/g, "");
  if (!host) return;
  const hostname = host.startsWith("[")
    ? host.slice(0, host.indexOf("]") + 1).toLowerCase()
    : (host.split(":")[0] ?? "").toLowerCase();
  if (!hostname) return;
  const local =
    hostname === "nolotus.local" ||
    hostname === "localhost" ||
    hostname === "[::1]" ||
    /^(\d{1,3}\.){3}\d{1,3}$/.test(hostname);
  return `${local ? "http" : "https"}://${host}`;
}

export function resolveDesktopSafeServer(server?: string): string {
  return !server || (getIsDesktopApp() && isLocalServerUrl(server)) ? SERVERS.MAIN : server;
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
      const currentRegistry = $snapshot.get().userAuthorityRegistry;
      const hasExisting = currentRegistry !== undefined && Object.prototype.hasOwnProperty.call(currentRegistry, userId);
      if (server) {
        if (hasExisting && currentRegistry[userId] === server) return;
        const registry = { ...currentRegistry };
        Object.defineProperty(registry, userId, { value: server, enumerable: true, configurable: true });
        update({ userAuthorityRegistry: registry });
      } else {
        if (!hasExisting) return;
        const registry = { ...currentRegistry };
        delete registry[userId];
        update({ userAuthorityRegistry: registry });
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
