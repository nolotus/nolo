import { safeParse, type BaseIssue, type BaseSchema } from "valibot";

export type ApiMethod =
  | "GET"
  | "POST"
  | "PATCH"
  | "PUT"
  | "DELETE"
  | "HEAD"
  | "QUERY"
  | "OPTIONS";

export type ApiErrorCode =
  | "invalid_input"
  | "invalid_output"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "timeout"
  | "aborted"
  | "internal"
  | "MANAGED_APP_AUTHORITY_CONTROLLED"
  | "CLIENT_UPGRADE_REQUIRED"
  /** 凭证错误（用户名/密码不匹配）：HTTP 仍可为 403，但语义上不是权限拒绝。 */
  | "invalid_credentials";

const API_ERROR_CODES = new Set<string>([
  "invalid_input",
  "invalid_output",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "timeout",
  "aborted",
  "internal",
  "MANAGED_APP_AUTHORITY_CONTROLLED",
  "CLIENT_UPGRADE_REQUIRED",
  "invalid_credentials",
]);

export function isApiErrorCode(value: unknown): value is ApiErrorCode {
  return typeof value === "string" && API_ERROR_CODES.has(value);
}

export interface ApiErrorShape {
  code: ApiErrorCode;
  message: string;
  status: number;
  details?: unknown;
}

export class ApiError extends Error {
  code: ApiErrorCode;
  status: number;
  details?: unknown;

  constructor(args: ApiErrorShape) {
    super(args.message);
    this.name = "ApiError";
    this.code = args.code;
    this.status = args.status;
    this.details = args.details;
  }
}

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: ApiError };

export type ApiWireEnvelope<T> =
  | { ok: true; data: T }
  | { ok: false; error: ApiErrorShape };

export type ApiAuthMode = "none" | "optional" | "required";

export interface ApiContext {
  requestId: string;
  token?: string;
  userId?: string;
}

export interface ApiHandlerArgs<TInput> {
  input: TInput;
  context: ApiContext;
  request?: Request;
}

export interface ApiProcedureContract<TInput, TOutput> {
  method: ApiMethod;
  path: string;
  auth?: ApiAuthMode;
  input: BaseSchema<unknown, TInput, BaseIssue<unknown>>;
  output: BaseSchema<unknown, TOutput, BaseIssue<unknown>>;
}

export interface ApiProcedure<TInput, TOutput>
  extends ApiProcedureContract<TInput, TOutput> {
  handler(args: ApiHandlerArgs<TInput>): Promise<ApiResult<TOutput>> | ApiResult<TOutput>;
}

export function createApiError(args: ApiErrorShape): ApiError {
  return new ApiError(args);
}

/**
 * Shared pure HTTP status → ApiErrorCode mapper.
 *
 * Auth error response builders (and similar API envelopes) map common client
 * statuses onto the contract code vocabulary. Keep one definition so
 * 400/401/403/404/409 classification cannot drift across adapters.
 */
export function apiErrorCodeFromStatus(status: number): ApiErrorCode {
  if (status === 400) return "invalid_input";
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 408) return "timeout";
  if (status === 426) return "CLIENT_UPGRADE_REQUIRED";
  return "internal";
}

/**
 * Shared pure ApiErrorCode → HTTP status mapper (inverse of
 * `apiErrorCodeFromStatus` for the common client codes).
 *
 * RPC dispatch and email inbound webhooks translate contract error codes into
 * response statuses. Keep one definition so unauthorized/forbidden/not_found/
 * invalid_input → 401/403/404/400 cannot drift; unknown codes become 500.
 */
export function apiStatusFromErrorCode(code: string): number {
  if (code === "unauthorized") return 401;
  if (code === "forbidden") return 403;
  if (code === "invalid_credentials") return 403;
  if (code === "not_found") return 404;
  if (code === "invalid_input") return 400;
  if (code === "timeout") return 408;
  if (code === "CLIENT_UPGRADE_REQUIRED") return 426;
  if (code === "aborted") return 499;
  return 500;
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function apiOk<T>(data: T): ApiResult<T> {
  return { ok: true, data };
}

export function apiErr(error: ApiError): ApiResult<never> {
  return { ok: false, error };
}

/** Legacy aliases preserved for `desktop-runtime/index.ts` re-exports. */
export const apiSuccess = apiOk;
export const apiError = apiErr;

export interface SanitizedValidationIssue {
  message: string;
  path?: Array<{ key: string | number }>;
}

const RECEIVED_SUFFIX_RE = /\bbut received\s+[\s\S]+$/i;

function sanitizeIssueMessage(message: string, received?: unknown): string {
  if (RECEIVED_SUFFIX_RE.test(message)) {
    return message.replace(RECEIVED_SUFFIX_RE, "but received [redacted]");
  }
  if (typeof received === "string" && received.length > 0 && message.includes(received)) {
    return message.split(received).join("[redacted]");
  }
  return message;
}

function sanitizePathKey(key: unknown): string | number {
  return typeof key === "string" || typeof key === "number" ? key : "[key]";
}

/**
 * Strips raw `input`, `value`, and `received` fields (and redacts echoed values in
 * `message`) from Valibot/Standard Schema issues before serializing across
 * HTTP/process boundaries so sensitive request fields or internal handler payloads
 * are never echoed in error responses.
 */
export function sanitizeValidationIssues(
  issues: readonly Pick<BaseIssue<unknown>, "message" | "path" | "received">[],
): SanitizedValidationIssue[] {
  return issues.map((issue) => {
    const message = sanitizeIssueMessage(issue.message, issue.received);
    const path =
      Array.isArray(issue.path) && issue.path.length > 0
        ? issue.path.map((segment) => ({ key: sanitizePathKey(segment.key) }))
        : undefined;
    return path ? { message, path } : { message };
  });
}

export function serializeApiError(error: ApiError): ApiErrorShape {
  return {
    code: error.code,
    message: error.message,
    status: error.status,
    ...(error.details !== undefined ? { details: error.details } : {}),
  };
}

export function defineApiContract<TInput, TOutput>(
  contract: ApiProcedureContract<TInput, TOutput>,
): ApiProcedureContract<TInput, TOutput> {
  return contract;
}

export function defineApiProcedure<TInput, TOutput>(
  procedure: ApiProcedure<TInput, TOutput>
): ApiProcedure<TInput, TOutput> {
  return procedure;
}

export function implementApiContract<TInput, TOutput>(
  contract: ApiProcedureContract<TInput, TOutput>,
  handler: ApiProcedure<TInput, TOutput>["handler"],
): ApiProcedure<TInput, TOutput> {
  return { ...contract, handler };
}

const DEFAULT_AUTH_COOKIE_NAME = "nolo_auth_token";

/**
 * Pure request token extractor supporting both `Authorization: Bearer <token>`
 * and the web `nolo_auth_token` cookie (matching `auth/server/token.ts`
 * precedence without pulling private `auth` imports into public packages).
 */
export function extractApiAuthToken(
  headers: { get(name: string): string | null | undefined },
  cookieName: string = DEFAULT_AUTH_COOKIE_NAME,
): string | undefined {
  const authHeader =
    headers.get("authorization") ?? headers.get("Authorization") ?? "";
  const bearer = authHeader.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (bearer) return bearer;

  const cookieHeader = headers.get("cookie") ?? headers.get("Cookie") ?? "";
  const prefix = `${cookieName}=`;
  const rawCookie = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(prefix))
    ?.slice(prefix.length);
  if (!rawCookie) return undefined;
  try {
    const decoded = decodeURIComponent(rawCookie).trim();
    return decoded || undefined;
  } catch {
    return undefined;
  }
}

export type ApiEnvelopeMode = "standard" | "raw";

export type ApiFetchFn = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export type ApiRequestDispatcher = (
  req: Request,
) => Response | Promise<Response>;

/**
 * Adapts an in-process `(req: Request) => Promise<Response>` dispatcher (such as
 * `createRouteTableDispatcher`) into a `fetch`-compatible transport so SSR and
 * server-side contract clients avoid loopback HTTP round-trips.
 */
export function createInProcessFetch(
  dispatch: ApiRequestDispatcher,
): ApiFetchFn {
  return async (input, init) => {
    const req =
      input instanceof Request && init === undefined
        ? input
        : new Request(input, init);
    const signal = req.signal;
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
    }
    if (!signal) {
      return dispatch(req);
    }
    let onAbort: (() => void) | undefined;
    const abortPromise = new Promise<never>((_resolve, reject) => {
      onAbort = () => {
        reject(signal.reason ?? new DOMException("The operation was aborted.", "AbortError"));
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([Promise.resolve(dispatch(req)), abortPromise]);
    } finally {
      if (onAbort) {
        signal.removeEventListener("abort", onAbort);
      }
    }
  };
}

export interface CallApiProcedureOptions {
  baseUrl: string;
  authToken?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: ApiFetchFn;
  /**
   * Response wire format:
   * - `"standard"` (default): expects `{ ok: true, data }` / `{ ok: false, error }`
   * - `"raw"`: validates direct JSON response body on 2xx and extracts `{ error }` on non-2xx
   */
  envelope?: ApiEnvelopeMode;
}

const PATH_PARAM_RE = /:([A-Za-z0-9_]+)/g;

/**
 * Replaces `:param` placeholders in a contract path using matching fields from
 * `input`, returning the resolved path plus remaining (non-path) input fields.
 */
export function interpolateContractPath(
  path: string,
  input: unknown,
): { ok: true; path: string; remainingInput: unknown; consumedKeys: string[] } | { ok: false; missingParam: string } {
  const matches = [...path.matchAll(PATH_PARAM_RE)];
  if (matches.length === 0) {
    return { ok: true, path, remainingInput: input, consumedKeys: [] };
  }

  const record =
    input && typeof input === "object" && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : undefined;

  const consumedKeys: string[] = [];
  let missingParam: string | undefined;

  const resolvedPath = path.replace(PATH_PARAM_RE, (_full, key: string) => {
    const hasOwn = record !== undefined && Object.prototype.hasOwnProperty.call(record, key);
    const raw = hasOwn ? record[key] : undefined;
    if (
      (typeof raw === "number" && !Number.isFinite(raw)) ||
      (typeof raw === "object" && raw !== null)
    ) {
      missingParam ??= key;
      return "";
    }
    const str = raw === undefined || raw === null ? "" : String(raw);
    if (str.length === 0 || str === "." || str === "..") {
      missingParam ??= key;
      return "";
    }
    consumedKeys.push(key);
    return encodeURIComponent(str);
  });

  if (missingParam) {
    return { ok: false, missingParam };
  }

  if (!record) {
    return { ok: true, path: resolvedPath, remainingInput: input, consumedKeys };
  }

  const remaining: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (!consumedKeys.includes(k)) {
      remaining[k] = v;
    }
  }
  return { ok: true, path: resolvedPath, remainingInput: remaining, consumedKeys };
}

/**
 * Lightweight, zero-dependency typed client for any `ApiProcedureContract`.
 * Validates input before sending, normalizes `{ ok, data/error }` envelopes,
 * and validates output with Valibot so Web, Desktop, RN, and CLI share one
 * exact contract without introducing an external RPC library.
 */
export async function callApiProcedure<TInput, TOutput>(
  contract: ApiProcedureContract<TInput, TOutput>,
  input: TInput,
  options: CallApiProcedureOptions,
): Promise<ApiResult<TOutput>> {
  const parsedInput = safeParse(contract.input, input);
  if (!parsedInput.success) {
    return apiErr(
      createApiError({
        code: "invalid_input",
        message: "Client input failed contract validation",
        status: 400,
        details: { issues: sanitizeValidationIssues(parsedInput.issues) },
      }),
    );
  }

  const interpolated = interpolateContractPath(contract.path, parsedInput.output);
  if (!interpolated.ok) {
    return apiErr(
      createApiError({
        code: "invalid_input",
        message: `Missing required path parameter: ${interpolated.missingParam}`,
        status: 400,
      }),
    );
  }

  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const base = options.baseUrl.replace(/\/+$/, "");
  let url = `${base}${interpolated.path}`;

  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(options.authToken ? { Authorization: `Bearer ${options.authToken}` } : {}),
    ...(options.headers ?? {}),
  };

  const MAX_TIMEOUT_MS = 2_147_483_647;
  const effectiveTimeoutMs =
    typeof options.timeoutMs === "number" &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs > 0
      ? Math.min(options.timeoutMs, MAX_TIMEOUT_MS)
      : undefined;

  let timedOut = false;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;
  let onCallerAbort: (() => void) | undefined;
  let effectiveSignal: AbortSignal | undefined = options.signal;

  if (effectiveTimeoutMs !== undefined) {
    controller = new AbortController();
    effectiveSignal = controller.signal;
    if (options.signal) {
      if (options.signal.aborted) {
        controller.abort(options.signal.reason);
      } else {
        onCallerAbort = () => controller!.abort(options.signal!.reason);
        options.signal.addEventListener("abort", onCallerAbort, { once: true });
      }
    }
    if (!controller.signal.aborted) {
      timeoutId = setTimeout(() => {
        timedOut = true;
        controller!.abort(
          new DOMException(`Request timed out after ${effectiveTimeoutMs}ms`, "TimeoutError"),
        );
      }, effectiveTimeoutMs);
    }
  }

  const cleanupSignal = () => {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
      timeoutId = undefined;
    }
    if (onCallerAbort && options.signal) {
      options.signal.removeEventListener("abort", onCallerAbort);
      onCallerAbort = undefined;
    }
  };

  const classifyAbortOrTimeout = (error: unknown): ApiError | null => {
    const errorName = error instanceof Error ? error.name : "";
    if (timedOut || errorName === "TimeoutError") {
      return createApiError({
        code: "timeout",
        message: error instanceof Error ? error.message : String(error),
        status: 408,
      });
    }
    if (options.signal?.aborted || errorName === "AbortError") {
      return createApiError({
        code: "aborted",
        message: error instanceof Error ? error.message : String(error),
        status: 0,
      });
    }
    return null;
  };

  const init: RequestInit = {
    method: contract.method,
    headers,
    ...(effectiveSignal ? { signal: effectiveSignal } : {}),
  };

  if (contract.method === "GET" || contract.method === "HEAD") {
    const params = new URLSearchParams();
    if (interpolated.remainingInput && typeof interpolated.remainingInput === "object") {
      for (const [key, value] of Object.entries(
        interpolated.remainingInput as Record<string, unknown>,
      )) {
        if (value !== undefined && value !== null) {
          params.set(key, String(value));
        }
      }
    }
    const qs = params.toString();
    if (qs) url += `${url.includes("?") ? "&" : "?"}${qs}`;
  } else {
    const remaining = interpolated.remainingInput;
    const isEmptyAfterPathParams =
      interpolated.consumedKeys.length > 0 &&
      remaining &&
      typeof remaining === "object" &&
      !Array.isArray(remaining) &&
      Object.keys(remaining as Record<string, unknown>).length === 0;
    if (!isEmptyAfterPathParams && remaining !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(remaining);
    }
  }

  let response: Response;
  let payload: unknown;
  try {
    try {
      response = await fetchFn(url, init);
    } catch (error) {
      const classified = classifyAbortOrTimeout(error);
      return apiErr(
        classified ??
          createApiError({
            code: "internal",
            message: error instanceof Error ? error.message : String(error),
            status: 0,
          }),
      );
    }

    try {
      payload = await response.json();
    } catch (error) {
      const classified = classifyAbortOrTimeout(error);
      if (classified) {
        return apiErr(classified);
      }
      return apiErr(
        createApiError({
          code: apiErrorCodeFromStatus(response.status),
          message: `Non-JSON response (HTTP ${response.status})`,
          status: response.status,
        }),
      );
    }
  } finally {
    cleanupSignal();
  }

  if ((options.envelope ?? "standard") === "raw") {
    if (!response.ok) {
      const errField =
        payload && typeof payload === "object"
          ? (payload as { error?: unknown }).error
          : undefined;
      const errObj =
        errField && typeof errField === "object"
          ? (errField as { code?: unknown; message?: unknown; details?: unknown })
          : undefined;
      const message =
        typeof errField === "string"
          ? errField
          : typeof errObj?.message === "string"
            ? errObj.message
            : `HTTP ${response.status}`;
      const code: ApiErrorCode = isApiErrorCode(errObj?.code)
        ? errObj.code
        : apiErrorCodeFromStatus(response.status);
      return apiErr(
        createApiError({
          code,
          message,
          status: response.status,
          ...(errObj?.details !== undefined ? { details: errObj.details } : {}),
        }),
      );
    }

    const parsedOutput = safeParse(contract.output, payload);
    if (!parsedOutput.success) {
      return apiErr(
        createApiError({
          code: "invalid_output",
          message: "Server response failed contract output validation",
          status: response.status,
          details: { issues: sanitizeValidationIssues(parsedOutput.issues) },
        }),
      );
    }
    return apiOk(parsedOutput.output);
  }

  if (
    !payload ||
    typeof payload !== "object" ||
    typeof (payload as { ok?: unknown }).ok !== "boolean"
  ) {
    return apiErr(
      createApiError({
        code: response.ok ? "invalid_output" : apiErrorCodeFromStatus(response.status),
        message: `Unexpected API envelope (HTTP ${response.status})`,
        status: response.status,
      }),
    );
  }

  const envelope = payload as ApiWireEnvelope<unknown>;
  if (!envelope.ok) {
    const err = envelope.error;
    return apiErr(
      createApiError({
        code: isApiErrorCode(err?.code) ? err.code : apiErrorCodeFromStatus(response.status),
        message: typeof err?.message === "string" ? err.message : `HTTP ${response.status}`,
        status:
          typeof err?.status === "number" && Number.isFinite(err.status) && err.status >= 0
            ? err.status
            : response.status,
        ...(err?.details !== undefined ? { details: err.details } : {}),
      }),
    );
  }

  const parsedOutput = safeParse(contract.output, envelope.data);
  if (!parsedOutput.success) {
    return apiErr(
      createApiError({
        code: "invalid_output",
        message: "Server response failed contract output validation",
        status: response.status,
        details: { issues: sanitizeValidationIssues(parsedOutput.issues) },
      }),
    );
  }

  return apiOk(parsedOutput.output);
}
