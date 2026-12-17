import { createContext, useContext, useSyncExternalStore } from "react";
import { useOptionalReduxStore } from "./reduxContext";
import { useAccountSession } from "identity/useAccountSession";
import { googleSessionServer } from "core/googleSessionScope";
import { createRuntimeServerStore, DEFAULT_RUNTIME_SERVERS, resolveDesktopSafeServer, type RuntimeServerSnapshot, type RuntimeServerStore } from "./runtimeServerStore";

type SessionSource = {
  getSnapshot: () => { activeAccountId?: string | null; sessionGeneration?: number; transition?: string };
  subscribe?: (listener: () => void) => () => void;
};
const controllers = new WeakMap<object, RuntimeServerStore>();

export const getRuntimeServerStore = (key: object) => controllers.get(key);
export function getRuntimeServerSnapshot(key: object | null | undefined): RuntimeServerSnapshot {
  return (key && controllers.get(key)?.getSnapshot()) || DEFAULT_RUNTIME_SERVERS;
}
export const getAuthorityHomeServer = (store: object, userId: string) =>
  controllers.get(store)?.getAuthorityHomeServer(userId) ?? null;

export function bindStoreRuntimeServer(
  store: { getState: () => object; subscribe: (listener: () => void) => () => void },
  initial?: Partial<RuntimeServerSnapshot>,
  session?: SessionSource | null,
) {
  const owner = createRuntimeServerStore(initial);
  controllers.set(store, owner);
  controllers.set(store.getState, owner);
  // The state object is only a lookup key for legacy callers, never data storage.
  let lastState: object | null = null;
  const associateState = () => {
    lastState = store.getState();
    controllers.set(lastState, owner);
  };
  associateState();
  const unsubscribe = store.subscribe(associateState);
  let previous = session?.getSnapshot();
  const unsubscribeSession = session?.subscribe?.(() => {
    const next = session.getSnapshot();
    const changed = previous?.activeAccountId !== next.activeAccountId ||
      previous?.sessionGeneration !== next.sessionGeneration ||
      (previous?.transition === "idle" && next.transition !== "idle");
    previous = next;
    if (changed) owner.clearAuthorityHomes();
  });
  if (session && (!previous?.activeAccountId || previous.transition !== "idle")) owner.clearAuthorityHomes();
  return () => {
    unsubscribeSession?.();
    unsubscribe();
    if (controllers.get(store) === owner) controllers.delete(store);
    if (controllers.get(store.getState) === owner) controllers.delete(store.getState);
    if (lastState && controllers.get(lastState) === owner) controllers.delete(lastState);
  };
}

const defaultOwner = createRuntimeServerStore();
export const RuntimeServerContext = createContext<RuntimeServerStore | null>(null);

function useBoundRuntimeServer(): RuntimeServerStore | undefined {
  const owner = useContext(RuntimeServerContext);
  // Optional form of useStore(), matching the preferences bridge: standalone
  // rendering is supported, but a Redux Provider resolves its own owner.
  const store = useOptionalReduxStore();
  return owner ?? (store && getRuntimeServerStore(store));
}

export function useStoreRuntimeServer(): RuntimeServerStore {
  return useBoundRuntimeServer() ?? defaultOwner;
}

function useRuntimeServerSnapshot(owner: RuntimeServerStore): RuntimeServerSnapshot {
  return useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getServerSnapshot);
}

export function useRuntimeServers(): RuntimeServerSnapshot {
  return useRuntimeServerSnapshot(useStoreRuntimeServer());
}

export function resolveCurrentServer({ currentServer }: RuntimeServerSnapshot, token?: string | null) {
  return googleSessionServer(token, currentServer) ?? resolveDesktopSafeServer(currentServer);
}

export function useCurrentServer() {
  return resolveCurrentServer(useRuntimeServers(), useAccountSession().activeToken);
}
/** Require an actual host when the caller must not use the default endpoint. */
export function useRemoteServer(): string;
export function useRemoteServer(options: { requireOwner: true }): string | undefined;
export function useRemoteServer(options?: { requireOwner: true }): string | undefined {
  const owner = useBoundRuntimeServer();
  const servers = useRuntimeServerSnapshot(owner ?? defaultOwner);
  const token = useAccountSession().activeToken;
  return options?.requireOwner && !owner ? undefined : resolveCurrentServer(servers, token);
}
