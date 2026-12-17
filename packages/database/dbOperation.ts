// DB lifecycle actions keep the old dispatch/result protocol without RTK.
const requestIdAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
function makeRequestId() {
  return Array.from({ length: 21 }, () => requestIdAlphabet[Math.floor(Math.random() * 64)]).join("");
}
class RejectedValue {
  constructor(readonly payload: unknown) {}
}

type SerializedError = Partial<Record<"name" | "message" | "stack" | "code", string>>;
function serializeError(failure: unknown): SerializedError {
  if (typeof failure !== "object" || failure === null) return { message: String(failure) };
  const error: SerializedError = {};
  for (const field of ["name", "message", "stack", "code"] as const) {
    const value = (failure as Record<string, unknown>)[field];
    if (typeof value === "string") error[field] = value;
  }
  return error;
}

// Match the permissive dispatch boundary used by the app, RN and custom turn runtimes.
type OperationContext = {
  dispatch: any;
  getState: () => any;
  extra: any;
  signal: AbortSignal;
  requestId: string;
  rejectWithValue: (payload: unknown) => RejectedValue;
};

type Action = { type: string };
export function dbAction<Args extends unknown[], A extends Action>(type: string, make: (...args: Args) => Omit<A, "type">) {
  return Object.assign((...args: Args): A => ({ ...make(...args), type }) as A, {
    type,
    toString: () => type,
    match: (action: unknown): action is A =>
      typeof action === "object" && action !== null &&
      (Object.getPrototypeOf(action) === null || Object.getPrototypeOf(Object.getPrototypeOf(action)) === null) &&
      (action as Action).type === type,
  });
}

type DbResult = { payload: any; meta?: any; error?: any };
export function unwrapDbResult<R extends DbResult>(action: R): Exclude<R, { error: any }>["payload"] {
  if (action.meta?.rejectedWithValue) throw action.payload;
  if (action.error) throw action.error;
  return action.payload;
}

export function dbOperation<Arg, Result>(
  name: string,
  run: (arg: Arg, context: OperationContext) => Result | Promise<Result>,
) {
  type Value = Exclude<Result, RejectedValue>;
  type Meta = { arg: Arg; requestId: string };
  type Pending = Action & { payload: undefined; meta: Meta & { requestStatus: "pending" } };
  type Fulfilled = Action & { payload: Value; meta: Meta & { requestStatus: "fulfilled" } };
  type Rejected = Action & { payload: unknown; error: SerializedError; meta: Meta & {
    requestStatus: "rejected"; rejectedWithValue: boolean; aborted: boolean; condition: boolean;
  } };
  const typePrefix = `db/${name}`;
  const pending = dbAction<[string, Arg, Record<string, unknown>?], Pending>(`${typePrefix}/pending`, (requestId, arg, meta) => ({
    payload: undefined, meta: { ...meta, arg, requestId, requestStatus: "pending" },
  }));
  const fulfilled = dbAction<[Value, string, Arg, Record<string, unknown>?], Fulfilled>(`${typePrefix}/fulfilled`, (payload, requestId, arg, meta) => ({
    payload, meta: { ...meta, arg, requestId, requestStatus: "fulfilled" },
  }));
  const rejected = dbAction<[unknown, string, Arg, unknown?, Record<string, unknown>?, boolean?], Rejected>(
    `${typePrefix}/rejected`,
    (failure, requestId, arg, payload, meta, rejectedWithValue: boolean = payload !== undefined) => {
      const error = serializeError(failure === undefined ? "Rejected" : failure);
      return { payload, error, meta: {
        ...meta, arg, requestId, requestStatus: "rejected", rejectedWithValue,
        aborted: error.name === "AbortError", condition: error.name === "ConditionError",
      } };
    },
  );

  const operation = (arg: Arg, options?: { signal?: AbortSignal }) =>
    (dispatch: any, getState: () => any, extra?: any) => {
      const controller = new AbortController();
      const { signal } = controller;
      const requestId = makeRequestId();
      const externalSignal = options?.signal;
      let abortReason: string | undefined;
      const abort = (reason?: string) => {
        if (signal.aborted) return;
        abortReason = reason;
        controller.abort();
      };
      const onExternalAbort = () => abort("External signal was aborted");
      if (externalSignal?.aborted) onExternalAbort();
      else externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

      let onAbort: (() => void) | undefined;
      const abortError = () => ({ name: "AbortError", message: abortReason || "Aborted" });
      const promise = (async (): Promise<Fulfilled | Rejected> => {
        let action: Fulfilled | Rejected;
        try {
          if (signal.aborted) throw abortError();
          dispatch(pending(requestId, arg));
          if (signal.aborted) throw abortError();
          const cancellation = new Promise<never>((_, reject) => {
            onAbort = () => reject(abortError());
            signal.addEventListener("abort", onAbort, { once: true });
          });
          cancellation.catch(() => undefined);
          const runPromise = Promise.resolve(
            run(arg, { dispatch, getState, extra, signal, requestId, rejectWithValue: value => new RejectedValue(value) }),
          ).then(payload => {
            if (payload instanceof RejectedValue) throw payload;
            return fulfilled(payload as Value, requestId, arg);
          });
          // Absorb late rejections from runPromise if cancellation wins Promise.race.
          runPromise.catch(() => undefined);
          action = await Promise.race([cancellation, runPromise]);
        } catch (error) {
          action = error instanceof RejectedValue
            ? rejected(undefined, requestId, arg, error.payload, undefined, true)
            : rejected(error, requestId, arg);
        } finally {
          if (onAbort) signal.removeEventListener("abort", onAbort);
          externalSignal?.removeEventListener("abort", onExternalAbort);
        }
        dispatch(action);
        return action;
      })();
      return Object.assign(promise, {
        arg, requestId, abort,
        unwrap: () => promise.then(unwrapDbResult),
      });
    };
  return Object.assign(operation, {
    pending, fulfilled, rejected, typePrefix,
    settled: (action: unknown): action is Fulfilled | Rejected => fulfilled.match(action) || rejected.match(action),
  });
}
