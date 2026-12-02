import { atom, type ReadableAtom } from "nanostores";
import { getIsDesktopApp } from "app/utils/env";
import { isLocalServerUrl } from "core/localOrigins";
import { SERVERS } from "database/config";
import { resolveUserAuthorityServer } from "database/authority/userAuthorityRegistry";

export type RuntimeServerSnapshot = Readonly<{
  currentServer: string;
  syncServers: readonly string[];
  isAutoSync: boolean;
  userAuthorityRegistry?: Readonly<Record<string, string>>;
}>;

export const DEFAULT_RUNTIME_SERVERS: RuntimeServerSnapshot = Object.freeze({
  currentServer: SERVERS.MAIN, syncServers: Object.freeze([]), isAutoSync: false,
});

export function resolveHostToCurrentServer(raw: string): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return;
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    try { return new URL(trimmed).origin; } catch { return; }
  }
  const host = trimmed.replace(/^\/+|\/+$/g, "");
  const [hostname] = host.split(":");
  if (!hostname) return;
  const local = ["nolotus.local", "localhost"].includes(hostname) || /^(\d{1,3}\.){3}\d{1,3}$/.test(hostname);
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
    const syncServers = next.syncServers === source?.syncServers ? current.syncServers : Object.freeze([...next.syncServers]);
    const userAuthorityRegistry = next.userAuthorityRegistry === source?.userAuthorityRegistry
      ? current.userAuthorityRegistry : next.userAuthorityRegistry && Object.freeze({ ...next.userAuthorityRegistry });
    source = next;
    if (next.currentServer === current.currentServer && next.isAutoSync === current.isAutoSync &&
        syncServers === current.syncServers && userAuthorityRegistry === current.userAuthorityRegistry) return;
    $snapshot.set(Object.freeze({ currentServer: next.currentServer, syncServers, isAutoSync: next.isAutoSync, userAuthorityRegistry }));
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
      const registry = { ...$snapshot.get().userAuthorityRegistry };
      if (server) Object.defineProperty(registry, userId, { value: server, enumerable: true, configurable: true });
      else delete registry[userId];
      update({ userAuthorityRegistry: registry });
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
