/**
 * Zero-dependency replacements for RTK `createAsyncThunk`.
 * - `createPlainAsyncThunk`: lightweight thunk returning `Promise<R>` with `.unwrap()`
 *   for thunks without `.pending`/`.fulfilled`/`.rejected` matchers.
 * - `createActionAsyncThunk`: full RTK-compatible action-envelope thunk supporting
 *   `.pending`/`.fulfilled`/`.rejected` action creators, `.match(action)`,
 *   `rejectWithValue(value)`, and `.unwrap()`.
 */
export type PlainThunkPromise<R> = Promise<R> & {
  unwrap: () => Promise<R>;
};

export type PlainThunkApi<S = any, D = any, E = any> = {
  dispatch: D;
  getState: () => S;
  extra: E;
  signal: AbortSignal;
  rejectWithValue: <V>(value: V) => V;
};

export function createPlainAsyncThunk<
  R,
  Arg = void,
  ThunkApi extends { state?: any; dispatch?: any; extra?: any } = any,
>(
  typePrefix: string,
  payloadCreator: (
    arg: Arg,
    thunkApi: PlainThunkApi<
      ThunkApi extends { state: infer S } ? S : any,
      ThunkApi extends { dispatch: infer D } ? D : any,
      ThunkApi extends { extra: infer E } ? E : any
    >,
  ) => Promise<R> | R,
): ActionAsyncThunk<R, Arg> {
  return createActionAsyncThunk<R, Arg, ThunkApi>(typePrefix, payloadCreator);
}

class RejectWithValueSignal<V = unknown> {
  readonly value: V;
  constructor(value: V) {
    this.value = value;
  }
}

export interface AsyncThunkActionCreator<T extends string = string> {
  (payload?: any, requestId?: string, arg?: any, ...rest: any[]): {
    type: T;
    payload?: any;
    meta?: Record<string, unknown>;
    error?: any;
  };
  type: T;
  match: (action: unknown) => action is {
    type: T;
    payload?: any;
    meta?: Record<string, unknown>;
    error?: any;
  };
}

export interface ActionAsyncThunk<R, Arg = void> {
  (...args: undefined extends Arg ? [arg?: Arg] : [arg: Arg]): (
    dispatch: any,
    getState: () => any,
    extra: any,
  ) => Promise<any> & { unwrap: () => Promise<R>; abort: (reason?: string) => void };
  typePrefix: string;
  pending: AsyncThunkActionCreator<string>;
  fulfilled: AsyncThunkActionCreator<string>;
  rejected: AsyncThunkActionCreator<string>;
}

let reqSeq = 0;

function makeActionCreator(
  type: string,
  status: "pending" | "fulfilled" | "rejected",
): AsyncThunkActionCreator {
  const creator = ((
    first?: any,
    second?: any,
    third?: any,
  ) => {
    if (status === "pending") {
      return {
        type,
        payload: undefined,
        meta: { requestId: first, arg: second, requestStatus: "pending" },
      };
    }
    if (status === "fulfilled") {
      return {
        type,
        payload: first,
        meta: { requestId: second, arg: third, requestStatus: "fulfilled" },
      };
    }
    return {
      type,
      payload: third,
      error: first instanceof Error ? { name: first.name, message: first.message, stack: first.stack } : first,
      meta: { requestId: second, requestStatus: "rejected" },
    };
  }) as unknown as AsyncThunkActionCreator;
  creator.type = type;
  creator.match = (action: unknown): action is any =>
    Boolean(action && typeof action === "object" && (action as any).type === type);
  return creator;
}

export function createActionAsyncThunk<
  R,
  Arg = void,
  ThunkApi extends { state?: any; dispatch?: any; extra?: any } = any,
>(
  typePrefix: string,
  payloadCreator: (
    arg: Arg,
    thunkApi: PlainThunkApi<
      ThunkApi extends { state: infer S } ? S : any,
      ThunkApi extends { dispatch: infer D } ? D : any,
      ThunkApi extends { extra: infer E } ? E : any
    >,
  ) => Promise<R> | R,
): ActionAsyncThunk<R, Arg> {
  const pending = makeActionCreator(`${typePrefix}/pending`, "pending");
  const fulfilled = makeActionCreator(`${typePrefix}/fulfilled`, "fulfilled");
  const rejected = makeActionCreator(`${typePrefix}/rejected`, "rejected");

  const thunkCreator = ((arg?: Arg) =>
    (dispatch: any, getState: () => any, extra: any) => {
      const requestId = `req_${++reqSeq}`;
      const controller = new AbortController();
      const safeDispatch = (action: any) => {
        if (typeof dispatch === "function") dispatch(action);
      };

      safeDispatch({
        type: pending.type,
        payload: undefined,
        meta: { arg, requestId, requestStatus: "pending" },
      });

      let rejectedError: unknown;
      let hasRejected = false;

      let rawPromise: Promise<R>;
      try {
        rawPromise = Promise.resolve(
          payloadCreator(arg as Arg, {
            dispatch,
            getState,
            extra,
            signal: controller.signal,
            rejectWithValue: (<V,>(value: V) =>
              new RejectWithValueSignal(value) as unknown as V),
          }),
        );
      } catch (syncErr) {
        rawPromise = Promise.reject(syncErr);
      }

      const promise = rawPromise.then(
          (result) => {
            if (result instanceof RejectWithValueSignal) {
              hasRejected = true;
              rejectedError = result.value;
              const action = {
                type: rejected.type,
                payload: result.value,
                error: { message: "Rejected" },
                meta: {
                  arg,
                  requestId,
                  requestStatus: "rejected",
                  rejectedWithValue: true,
                },
              };
              safeDispatch(action);
              return action;
            }
            const action = {
              type: fulfilled.type,
              payload: result,
              meta: { arg, requestId, requestStatus: "fulfilled" },
            };
            safeDispatch(action);
            return action;
          },
          (err) => {
            hasRejected = true;
            rejectedError = err;
            const serializedError =
              err && typeof err === "object"
                ? {
                    name: (err as any).name,
                    message: (err as any).message ?? String(err),
                    stack: (err as any).stack,
                    code: (err as any).code,
                  }
                : { message: String(err) };
            const action = {
              type: rejected.type,
              payload: undefined,
              error: serializedError,
              meta: {
                arg,
                requestId,
                requestStatus: "rejected",
                rejectedWithValue: false,
              },
            };
            safeDispatch(action);
            return action;
          },
        ) as Promise<any> & {
        unwrap: () => Promise<R>;
        abort: (reason?: string) => void;
      };

      promise.unwrap = () =>
        promise.then((action) => {
          if (hasRejected || action?.meta?.requestStatus === "rejected") {
            throw rejectedError ?? action?.payload ?? action?.error;
          }
          return action.payload as R;
        });
      promise.abort = (reason?: string) => controller.abort(reason);
      return promise;
    }) as unknown as ActionAsyncThunk<R, Arg>;

  thunkCreator.typePrefix = typePrefix;
  thunkCreator.pending = pending;
  thunkCreator.fulfilled = fulfilled;
  thunkCreator.rejected = rejected;
  return thunkCreator;
}

export const createAsyncThunk = createActionAsyncThunk;
