import { createMessageStore } from "chat/messages/messageStore";
import { bindStoreMessage } from "chat/messages/storeMessage";
import { withMessageStoreState } from "chat/messages/messageReduxBridge";
import { createDbEntityStore, type DbEntitySnapshot } from "database/dbEntityStore";
import { createDbReduxBridge } from "database/dbReduxBridge";
import { bindStoreRuntimeServer, getRuntimeServerStore } from "app/settings/storeRuntimeServer";
import { getUserPreferencesStore } from "app/settings/storeUserPreferences";
import { initialState as initialRuntimeServer } from "app/settings/settingInitialState";
import type { RuntimeServerSnapshot } from "app/settings/runtimeServerStore";
import type { SettingState } from "app/settings/settingTypes";
import { bindUserPreferencesToSettings } from "app/settings/settingThunks";
import { configureStore, type ThunkDispatch, type UnknownAction } from "@reduxjs/toolkit";
import { useContext } from "react";
import { ReactReduxContext, TypedUseSelectorHook, useDispatch, useSelector } from "react-redux";
import { createReduxShell, type ReduxShellState } from "./reducer";
import { bindStoreDeviceAppearance } from "app/theme/storeDeviceAppearance";
import { createDeviceAppearanceController } from "app/theme/deviceAppearanceController";
import { SYSTEM_DARK_MEDIA_QUERY } from "app/theme/themeModeBootstrap";
import {
  attachSessionSnapshot,
  configureSessionSnapshot,
} from "app/sessionSnapshot";
import { selectRemoteServer, selectRemoteServers } from "app/settings/settingSlice";
import {
  bindStoreSessionRuntime,
  createStoreSessionCore,
  type AccountSessionCore,
  type AccountSessionService,
} from "identity/storeSession";
import { withIdentitySessionReader } from "identity/sessionSource";
import { selectIdentityUserBalance, selectIdentityUserId, selectIdentityToken } from "identity";
import type { TokenManager } from "identity/authTypes";
import type { Level } from "level";

export type RootState = ReduxShellState;

// Transport snapshot only; neither field lives in the Redux root.
export type AppPreloadedState = { db?: DbEntitySnapshot; settings?: Partial<SettingState> };

export type AppExtra = {
  db: Level<string, any> | null;
  tokenManager: TokenManager | null;
  /**
   * Session orchestration owner (Phase 2). Populated by `createAppStore` when a
   * Core + TokenManager are available (browser / RN); null in SSR. Auth slice
   * lifecycle thunks delegate to it, and web callers may use it directly via
   * `getAccountSessionService` / `useAccountSessionService`.
   */
  accountSession?: AccountSessionService | null;
  /**
   * Chat queue adapter (cross-platform queue core → Redux bridge). Populated
   * after the store is created in `createAppStore`. Lifecycle thunks
   * (`runChatQueueTurnEnd` / `runChatQueueTurnStart`) read this to forward
   * agent-turn events to the queue runtime. Absent in tests that don't wire
   * the adapter, in which case the thunks are no-ops.
   */
  chatQueueAdapter?: unknown;
};

// AppDispatch: loose on purpose for full-repo typecheck.
// buildCreateSlice / create.asyncThunk 导出常被推断成 `void | AsyncThunk` 联合；
// 严格 ThunkDispatch 会在 call site 炸掉。返回值用 `any`（不是 unknown）以保留
// 既有 `.unwrap()` 后属性访问（green gate 依赖这一点）。
type DispatchResult = Promise<any> & {
  unwrap: () => Promise<any>;
  then: Promise<any>["then"];
  catch: Promise<any>["catch"];
  finally: Promise<any>["finally"];
};

export type AppDispatch = ((action: any) => DispatchResult) &
  ThunkDispatch<RootState, AppExtra, UnknownAction>;

// 已知调用的是 thunk 时，可指定 unwrap 的结果类型。
export type TypedThunkDispatch = <T = any>(
  action: any
) => Promise<T> & { unwrap: () => Promise<T> };

/** Strip void|union from buildCreateSlice async thunk action creators. */
export function asThunkActionCreator<A extends any[], R = any>(
  creator: ((...args: A) => R) | void | object | unknown
): (...args: A) => R {
  return creator as (...args: A) => R;
}

/** Dispatch a (possibly void-union) thunk/action and keep unwrap(). */
export function dispatchThunk<T = any>(
  dispatch: AppDispatch | ((action: any) => any),
  action: any
): Promise<T> & { unwrap: () => Promise<T> } {
  return (dispatch as (a: any) => Promise<T> & { unwrap: () => Promise<T> })(
    action
  );
}

export type AppThunkApi = {
  dispatch: AppDispatch;
  getState: () => RootState;
  extra: AppExtra;
};

interface CreateStoreOptions {
  dbInstance?: Level<string, any>;
  tokenManager?: TokenManager;
  preloadedState?: AppPreloadedState;
  preloadedRuntimeServer?: Partial<RuntimeServerSnapshot>;
  accountSessionCore?: AccountSessionCore;
}

export const createAppStore = (options: CreateStoreOptions = {}): any => {
  const created = createAppStoreInner(options);
  // Bind one appearance controller per store. SSR and RN cannot access browser
  // storage here; platform hosts may rebind with their own storage adapter.
  const browserStorage = (() => {
    if (typeof document === "undefined") return null;
    try { return typeof localStorage !== "undefined" ? localStorage : null; }
    catch { return null; }
  })();
  const systemPrefersDark = (() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    try {
      return window.matchMedia(SYSTEM_DARK_MEDIA_QUERY).matches;
    } catch {
      // An embedded/locked-down WebView may block media queries.
      return false;
    }
  })();
  bindStoreDeviceAppearance(
    created,
    createDeviceAppearanceController(browserStorage, systemPrefersDark),
  );
  // 会话快照桥挂载：usage 域读端（token/server/balance/userId）脱离 redux API。
  // reader 在此组装（本文件已 import 全部 slice，无循环风险）。
  // SSR（server/render、ssrPreload）不挂载快照：模块级单例在“每请求一个 store”
  // 的并发下会串扰（W2，2026-08-21 review）。客户端才有 window。
  if (typeof window !== "undefined") {
    configureSessionSnapshot((state) => ({
      token: selectIdentityToken(state) ?? null,
      server: selectRemoteServer(state) || "",
      balance: selectIdentityUserBalance(state),
      userId: selectIdentityUserId(state) ?? null,
      servers: selectRemoteServers(state),
    }));
    attachSessionSnapshot(created, getRuntimeServerStore(created)!.subscribe);
  }
  return created;
};

const createAppStoreInner = (options: CreateStoreOptions = {}): any => {
  const { dbInstance, tokenManager, preloadedState, preloadedRuntimeServer } = options;
  const { settings: legacySettings, db: preloadedDb } = preloadedState ?? {};
  const { currentServer, syncServers, isAutoSync, userAuthorityRegistry } = legacySettings ?? {};

  // Bind durable explicit-sync mapping persistence to the same client DB.
  // Dynamic import avoids static cycles; best-effort when DB is present.
  if (dbInstance) {
    void import("database/sync/syncMapping")
      .then(({ bindSyncMappingClientDb }) => {
        bindSyncMappingClientDb(dbInstance);
      })
      .catch(() => {
        /* mapping store optional during SSR / partial bundles */
      });
  }

  // Mutable thunk-extra container. The chat queue adapter is populated after
  // the store exists (it needs the store reference to dispatch continuation
  // sends on drain), but the thunks already capture `extra` by reference at
  // dispatch time, so a late fill-in is visible to them.
  const extra: AppExtra = {
    db: dbInstance || null,
    tokenManager: tokenManager || null,
    accountSession: null,
  };

  // Session ownership (Phase 5): AccountSessionService owns the lifecycle
  // orchestration, AccountSessionCore owns identity state. There is no Redux
  // mirror and no module-global Core: web/desktop creates its Core per store
  // here; SSR (no window) creates no Core and no service — per-request stores
  // must not share mutable session state.
  const sessionCore =
    options.accountSessionCore || createStoreSessionCore();

  const messageStore = createMessageStore();
  const dbEntityStore = createDbEntityStore(preloadedDb);
  const dbBridge = createDbReduxBridge(dbEntityStore);
  const rootReducer = createReduxShell();
  const store = configureStore({
    // Per-store identity binding (Phase 5): every state this store produces
    // carries its own runtime's snapshot reader, so the non-React identity
    // selectors resolve the owning store's session even when several stores
    // are composed in one process (tests, RN fast refresh). SSR (no Core)
    // stays unwrapped and reads logged-out.
    reducer: dbBridge.withState(withMessageStoreState(
      sessionCore ? withIdentitySessionReader(rootReducer, sessionCore) : rootReducer,
      messageStore,
    )),
    middleware: (getDefaultMiddleware) =>
      getDefaultMiddleware({
        serializableCheck: false,
        thunk: { extraArgument: extra },
      }).concat(dbBridge.middleware),
  });

  bindStoreMessage(store, messageStore);
  dbBridge.bind(store);
  const disposeRuntimeServer = bindStoreRuntimeServer(store, {
    ...initialRuntimeServer,
    ...(currentServer !== undefined ? { currentServer } : {}),
    ...(syncServers !== undefined ? { syncServers } : {}),
    ...(isAutoSync !== undefined ? { isAutoSync } : {}),
    userAuthorityRegistry,
    ...preloadedRuntimeServer,
  }, sessionCore);

  bindStoreSessionRuntime({
    store,
    extra,
    sessionCore,
    tokenManager,
    getServerUrl: () => selectRemoteServer(store.getState() as any),
  });

  const disposePreferences = bindUserPreferencesToSettings(store, sessionCore, typeof window !== "undefined");
  if (legacySettings) {
    const preferences = getUserPreferencesStore(store.getState);
    preferences.hydrate(preferences.getSession(), legacySettings);
  }
  const disposeSession = (store as any).disposeAccountSession;
  (store as any).disposeAccountSession = () => {
    disposePreferences();
    disposeRuntimeServer();
    disposeSession?.();
  };

  // Wire the chat queue adapter now that the store exists. Dynamic import to
  // avoid pulling the chat package into SSR/test bundles that never dispatch
  // agent turns; if it fails (e.g. missing dep in a partial bundle), the
  // lifecycle thunks simply stay no-ops.
  void import("chat/queue/chatQueueReduxAdapter")
    .then(({ ChatQueueReduxAdapter }) => {
      extra.chatQueueAdapter = new ChatQueueReduxAdapter(store);
    })
    .catch(() => {
      /* chat queue adapter optional in non-chat bundles */
    });

  return store;
};

export type AppStore = any;
// RootState IS defined directly above — no AppStore dependency.

export const useAppSelector: TypedUseSelectorHook<RootState> = useSelector;
export const useAppDispatch = () => useDispatch<AppDispatch>();

/** Read the session orchestration owner bound to a store (null when absent). */
export const getAccountSessionService = (
  store: { accountSession?: AccountSessionService | null } | null | undefined
): AccountSessionService | null => store?.accountSession ?? null;

/**
 * Detach a store's session runtime. Idempotent: safe to call repeatedly and
 * on stores that never composed a session runtime (SSR). Runtimes that
 * recreate stores (tests, RN fast refresh) must dispose stale stores.
 */
export const disposeAccountSessionStore = (
  store: { disposeAccountSession?: () => void } | null | undefined
): void => {
  store?.disposeAccountSession?.();
};

/**
 * Hook form for web callers that issue session commands directly.
 * Provider-less/SSR safe: resolves to null when no store context exists.
 */
export const useAccountSessionService = (): AccountSessionService | null => {
  const contextValue = useContext(ReactReduxContext) as
    | { store?: { accountSession?: AccountSessionService | null } }
    | undefined;
  return getAccountSessionService(contextValue?.store);
};

declare global {
  interface Window {
    __PRELOADED_STATE__?: AppPreloadedState;
    __NOLO_DESKTOP__?: boolean;
    __NOLO_DESKTOP_CWD__?: string;
    __appInitPerf?: {
      start(label: string): void;
      end(label: string): void;
    };
    __sidebarPerfTiming?: {
      measure: (label: string) => void;
      marks: Record<string, number>;
    };
  }
}
