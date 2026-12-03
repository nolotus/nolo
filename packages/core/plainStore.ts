export { createAsyncThunk } from "./plainAsyncThunk";
/**
 * Zero-dependency Redux-compatible store & thunk types.
 * Replaces `@reduxjs/toolkit` `configureStore` in production stores while
 * staying 100% compatible with `react-redux` (`Provider`, `useStore`,
 * `useSelector`, `useDispatch`) and Redux middleware (`storeApi => next => action`).
 */

export interface Action<T extends string = string> {
  type: T;
}

export interface UnknownAction extends Action<string> {
  [extraProps: string]: unknown;
}

export type ThunkAction<
  ReturnType,
  State,
  ExtraThunkArg,
  BasicAction extends Action = UnknownAction,
> = (
  dispatch: ThunkDispatch<State, ExtraThunkArg, BasicAction>,
  getState: () => State,
  extraArgument: ExtraThunkArg,
) => ReturnType;

export interface ThunkDispatch<
  State,
  ExtraThunkArg,
  BasicAction extends Action = UnknownAction,
> {
  <ReturnType>(
    thunkAction: ThunkAction<ReturnType, State, ExtraThunkArg, BasicAction>,
  ): ReturnType;
  <A extends BasicAction>(action: A): A;
  <ReturnType, A extends BasicAction>(
    action: A | ThunkAction<ReturnType, State, ExtraThunkArg, BasicAction>,
  ): A | ReturnType;
}

export type PlainMiddleware<S = any, A = any> = (api: {
  getState: () => S;
  dispatch: (action: any) => any;
}) => (next: (action: A) => any) => (action: A) => any;

export interface PlainStore<S = any, E = any, A extends Action = UnknownAction> {
  getState: () => S;
  dispatch: ThunkDispatch<S, E, A>;
  subscribe: (listener: () => void) => () => void;
  replaceReducer: (nextReducer: (state: S | undefined, action: any) => S) => void;
}

export interface CreatePlainStoreOptions<S = any, E = any> {
  reducer: (state: S | undefined, action: any) => S;
  preloadedState?: S;
  extra?: E;
  middlewares?: readonly PlainMiddleware<S, any>[];
}

export function createPlainStore<S = any, E = any>(
  options: CreatePlainStoreOptions<S, E>,
): PlainStore<S, E> {
  let currentReducer = options.reducer;
  let currentState: S = currentReducer(options.preloadedState, {
    type: "@@plain-store/INIT",
  });
  const listeners = new Set<() => void>();

  const getState = (): S => currentState;

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const baseDispatch = (action: any): any => {
    if (typeof action === "function") {
      return action(dispatch, getState, options.extra);
    }
    currentState = currentReducer(currentState, action);
    for (const listener of [...listeners]) {
      listener();
    }
    return action;
  };

  let dispatch: any = baseDispatch;
  const middlewares = options.middlewares ?? [];
  if (middlewares.length > 0) {
    const middlewareApi = {
      getState,
      dispatch: (action: any) => dispatch(action),
    };
    const chain = middlewares.map((mw) => mw(middlewareApi));
    dispatch = chain.reduceRight<(action: any) => any>(
      (next, mw) => mw(next),
      baseDispatch,
    );
  }

  const replaceReducer = (
    nextReducer: (state: S | undefined, action: any) => S,
  ): void => {
    currentReducer = nextReducer;
    baseDispatch({ type: "@@plain-store/REPLACE" });
  };

  return {
    getState,
    dispatch,
    subscribe,
    replaceReducer,
  };
}

export function combineReducers<M extends Record<string, (state: any, action: any) => any>>(
  reducers: M,
): (state: any, action: any) => { [K in keyof M]: ReturnType<M[K]> } {
  const keys = Object.keys(reducers);
  return (state: Record<string, any> = {}, action: any) => {
    let hasChanged = false;
    const nextState: Record<string, any> = {};
    for (const key of keys) {
      const reducer = reducers[key];
      const prevForKey = state[key];
      const nextForKey = reducer(prevForKey, action);
      nextState[key] = nextForKey;
      if (nextForKey !== prevForKey) hasChanged = true;
    }
    return (hasChanged || keys.length !== Object.keys(state).length ? nextState : state) as any;
  };
}

/**
 * RTK `Tuple`-compatible middleware array supporting chainable `.prepend()` and `.concat()`.
 */
export class PlainMiddlewareTuple extends Array<PlainMiddleware> {
  constructor(...items: PlainMiddleware[]) {
    super();
    if (items.length > 0) this.push(...items);
  }

  static override get [Symbol.species]() {
    return Array;
  }

  static fromItems(items: readonly PlainMiddleware[]): PlainMiddlewareTuple {
    const tuple = new PlainMiddlewareTuple();
    if (items.length > 0) tuple.push(...items);
    return tuple;
  }

  override concat(
    ...items: (PlainMiddleware | ConcatArray<PlainMiddleware>)[]
  ): PlainMiddlewareTuple {
    return PlainMiddlewareTuple.fromItems(super.concat(...items));
  }

  prepend(
    ...items: (PlainMiddleware | readonly PlainMiddleware[])[]
  ): PlainMiddlewareTuple {
    const prefix: PlainMiddleware[] = [];
    for (const item of items) {
      if (Array.isArray(item)) prefix.push(...item);
      else prefix.push(item as PlainMiddleware);
    }
    return PlainMiddlewareTuple.fromItems([...prefix, ...this]);
  }
}

/**
 * Drop-in zero-dependency `configureStore` compatibility helper for test harnesses.
 */
export function configureStore<S = any>(options: {
  reducer: ((state: any, action: any) => S) | Record<string, (state: any, action: any) => any>;
  preloadedState?: any;
  middleware?: (getDefaultMiddleware: (opts?: any) => PlainMiddlewareTuple) => PlainMiddleware[];
  devTools?: boolean;
}): PlainStore<S, any> {
  const reducer =
    typeof options.reducer === "function"
      ? options.reducer
      : combineReducers(options.reducer);

  let extra: any = undefined;
  const getDefaultMiddleware = (opts?: any): PlainMiddlewareTuple => {
    if (opts && typeof opts === "object" && opts.thunk && typeof opts.thunk === "object") {
      extra = opts.thunk.extraArgument;
    }
    return new PlainMiddlewareTuple();
  };
  const middlewares = options.middleware ? options.middleware(getDefaultMiddleware) : [];
  return createPlainStore({
    reducer,
    preloadedState: options.preloadedState,
    extra,
    middlewares: Array.isArray(middlewares) ? middlewares : [],
  });
}

export function legacy_createStore<S = any>(
  reducer: (state: any, action: any) => S,
  preloadedState?: S,
): PlainStore<S, any> {
  return createPlainStore({ reducer, preloadedState });
}
