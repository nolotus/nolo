/**
 * Zero-dependency React 19 bindings for PlainStore (`Provider`, `ReactReduxContext`,
 * `useStore`, `useDispatch`, `useSelector`).
 * Replaces `react-redux` across Web, SSR, Desktop, and React Native.
 */
import React, {
  createContext,
  useContext,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import type { Action, PlainStore, UnknownAction } from "./plainStore";

export interface StoreContextValue<
  S = any,
  A extends Action = UnknownAction,
> {
  store: PlainStore<S, any, A>;
}

export const StoreContext = createContext<StoreContextValue | null>(null);
StoreContext.displayName = "PlainStoreContext";

/** Compatibility alias for legacy `useContext(ReactReduxContext)` callers. */
export const ReactReduxContext = StoreContext;

export interface ProviderProps<S = any, A extends Action = UnknownAction> {
  store: PlainStore<S, any, A>;
  context?: React.Context<StoreContextValue<S, A> | null>;
  children?: React.ReactNode;
}

export function Provider<S = any, A extends Action = UnknownAction>({
  store,
  context,
  children,
}: ProviderProps<S, A>): React.JSX.Element {
  const Ctx = (context ?? StoreContext) as React.Context<StoreContextValue<S, A> | null>;
  const value = useMemo(() => ({ store }), [store]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore<S = any, A extends Action = UnknownAction>(): PlainStore<
  S,
  any,
  A
> {
  const ctx = useContext(StoreContext);
  if (!ctx?.store) {
    throw new Error(
      "could not find store context value; please ensure the component is wrapped in a <Provider>",
    );
  }
  return ctx.store as PlainStore<S, any, A>;
}

export function useDispatch<TDispatch = any>(): TDispatch {
  const store = useStore();
  return store.dispatch as unknown as TDispatch;
}

export type EqualityFn<T> = (a: T, b: T) => boolean;

export interface TypedUseSelectorHook<TState> {
  <TSelected>(
    selector: (state: TState) => TSelected,
    equalityFn?: EqualityFn<TSelected>,
  ): TSelected;
}

export function useSelector<TState = any, TSelected = unknown>(
  selector: (state: TState) => TSelected,
  equalityFn: EqualityFn<TSelected> = Object.is,
): TSelected {
  const store = useStore<TState>();
  const cacheRef = useRef<{
    state: TState;
    selector: (state: TState) => TSelected;
    value: TSelected;
  } | null>(null);

  const getSnapshot = (): TSelected => {
    const nextState = store.getState();
    const cached = cacheRef.current;
    if (
      cached &&
      Object.is(cached.state, nextState) &&
      cached.selector === selector
    ) {
      return cached.value;
    }
    const nextValue = selector(nextState);
    if (cached && equalityFn(cached.value, nextValue)) {
      cached.state = nextState;
      cached.selector = selector;
      return cached.value;
    }
    cacheRef.current = {
      state: nextState,
      selector,
      value: nextValue,
    };
    return nextValue;
  };

  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}
