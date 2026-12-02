import { ulid } from "ulid";

// Preserve the dispatched operation contract without a Redux slice or middleware.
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
  extra?: any;
  signal: AbortSignal;
  requestId: string;
  rejectWithValue: (payload: unknown) => RejectedValue;
};

type Action = { type: string };
function lifecycle<Args extends unknown[], A extends Action>(type: string, make: (...args: Args) => Omit<A, "type">) {
  return Object.assign((...args: Args): A => ({ ...make(...args), type }) as A, {
    type,
    toString: () => type,
    match: (action: unknown): action is A =>
      typeof action === "object" && action !== null && (action as Action).type === type,
  });
}

export function messageOperation<Arg, Result>(
  name: string,
  run: (arg: Arg, context: OperationContext) => Result | Promise<Result>,
  apply: (getState: () => unknown, action: Action) => void,
) {
  type Value = Exclude<Result, RejectedValue>;
  type Meta = { arg: Arg; requestId: string };
  type Pending = Action & { payload: undefined; meta: Meta & { requestStatus: "pending" } };
  type Fulfilled = Action & { payload: Value; meta: Meta & { requestStatus: "fulfilled" } };
  type Rejected = Action & { payload: unknown; error: SerializedError; meta: Meta & {
    requestStatus: "rejected"; rejectedWithValue: boolean; aborted: boolean; condition: boolean;
  } };
  const typePrefix = `message/${name}`;
  const pending = lifecycle<[string, Arg], Pending>(`${typePrefix}/pending`, (requestId, arg) => ({
    payload: undefined, meta: { arg, requestId, requestStatus: "pending" },
  }));
  const fulfilled = lifecycle<[Value, string, Arg], Fulfilled>(`${typePrefix}/fulfilled`, (payload, requestId, arg) => ({
    payload, meta: { arg, requestId, requestStatus: "fulfilled" },
  }));
  const rejected = lifecycle<[unknown, string, Arg, unknown?, boolean?], Rejected>(
    `${typePrefix}/rejected`,
    (failure, requestId, arg, payload, rejectedWithValue = payload !== undefined) => {
      const error = serializeError(failure || "Rejected");
      return { payload, error, meta: {
        arg, requestId, requestStatus: "rejected", rejectedWithValue,
        aborted: error.name === "AbortError", condition: error.name === "ConditionError",
      } };
    },
  );

  const operation = (arg: Arg, options?: { signal?: AbortSignal }) =>
    (dispatch: any, getState: () => any, extra?: any) => {
      const controller = new AbortController();
      const { signal } = controller;
      const requestId = ulid();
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
      const publish = (action: Pending | Fulfilled | Rejected) => {
        apply(getState, action);
        return dispatch(action);
      };
      const promise = (async (): Promise<Fulfilled | Rejected> => {
        let action: Fulfilled | Rejected;
        try {
          if (signal.aborted) throw abortError();
          const cancellation = new Promise<never>((_, reject) => {
            onAbort = () => reject(abortError());
            signal.addEventListener("abort", onAbort, { once: true });
          });
          const payload = await Promise.race([cancellation, (async () => {
            publish(pending(requestId, arg));
            if (signal.aborted) throw abortError();
            return run(arg, { dispatch, getState, extra, signal, requestId, rejectWithValue: value => new RejectedValue(value) });
          })()]);
          action = payload instanceof RejectedValue
            ? rejected(null, requestId, arg, payload.payload, true)
            : fulfilled(payload as Value, requestId, arg);
        } catch (error) {
          action = rejected(error, requestId, arg);
        } finally {
          if (onAbort) signal.removeEventListener("abort", onAbort);
          externalSignal?.removeEventListener("abort", onExternalAbort);
        }
        publish(action);
        return action;
      })();
      return Object.assign(promise, {
        arg, requestId, abort,
        unwrap: () => promise.then(action => {
          if (fulfilled.match(action)) return action.payload;
          throw action.meta.rejectedWithValue ? action.payload : action.error;
        }),
      });
    };
  return Object.assign(operation, {
    pending, fulfilled, rejected, typePrefix,
    settled: (action: unknown): action is Fulfilled | Rejected => fulfilled.match(action) || rejected.match(action),
  });
}
