import { authorityRequestErrorResponse } from "core/authAuthorityError";
import { toErrorMessage } from "core/errorMessage";
import { safeParse } from "valibot";
import {
  createApiError,
  extractApiAuthToken,
  isApiError,
  sanitizeValidationIssues,
  serializeApiError,
  type ApiAuthMode,
  type ApiContext,
  type ApiMethod,
  type ApiProcedure,
} from "./apiContract";

const JSON_HEADERS: Record<string, string> = {
  "Content-Type": "application/json",
};

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

const CORS_MAX_AGE = "86400";

const json = (payload: unknown, status: number, enableCors: boolean) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...JSON_HEADERS,
      ...(enableCors ? CORS_HEADERS : {}),
    },
  });

const nextRequestId = () =>
  `api-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function resolveRouteParams(
  req: Request,
  explicitParams?: Record<string, string>,
): Record<string, string> | undefined {
  const fromReq = (req as Request & { params?: Record<string, string> }).params;
  const candidate =
    explicitParams && Object.keys(explicitParams).length > 0
      ? explicitParams
      : fromReq && Object.keys(fromReq).length > 0
        ? fromReq
        : undefined;
  if (!candidate) return undefined;

  const decoded: Record<string, string> = {};
  for (const [key, value] of Object.entries(candidate)) {
    try {
      decoded[key] = decodeURIComponent(value);
    } catch {
      throw createApiError({
        code: "invalid_input",
        message: `Invalid percent-encoding in route parameter: ${key}`,
        status: 400,
      });
    }
  }
  return decoded;
}

export const DEFAULT_MAX_API_BODY_BYTES = 16 * 1024 * 1024;

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

function bodyTooLargeError(maxBodyBytes: number) {
  return createApiError({
    code: "invalid_input",
    message: `Request body exceeds maximum allowed size (${maxBodyBytes} bytes)`,
    status: 413,
  });
}

async function readBoundedTextBody(
  req: Request,
  maxBodyBytes: number,
): Promise<string> {
  if (maxBodyBytes === Infinity) {
    return req.text();
  }

  const contentLengthHeader = req.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const declaredBytes = Number(contentLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBodyBytes) {
      throw bodyTooLargeError(maxBodyBytes);
    }
  }

  if (!req.body) {
    const text = await req.text();
    if (TEXT_ENCODER.encode(text).byteLength > maxBodyBytes) {
      throw bodyTooLargeError(maxBodyBytes);
    }
    return text;
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBodyBytes) {
        await reader.cancel().catch(() => {});
        throw bodyTooLargeError(maxBodyBytes);
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Already released or closed.
    }
  }

  if (chunks.length === 0) return "";
  if (chunks.length === 1) {
    return TEXT_DECODER.decode(chunks[0]);
  }
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return TEXT_DECODER.decode(merged);
}

async function parseInput(
  req: Request,
  method: ApiMethod,
  routeParams?: Record<string, string>,
  maxBodyBytes: number = DEFAULT_MAX_API_BODY_BYTES,
): Promise<unknown> {
  let raw: unknown;
  if (method === "GET" || method === "HEAD") {
    raw = Object.fromEntries(new URL(req.url).searchParams);
  } else {
    const text = await readBoundedTextBody(req, maxBodyBytes);
    if (text.trim().length === 0) {
      if (routeParams) {
        raw = {};
      } else {
        throw createApiError({
          code: "invalid_input",
          message: "Request body must be valid JSON",
          status: 400,
        });
      }
    } else {
      try {
        raw = JSON.parse(text);
      } catch {
        throw createApiError({
          code: "invalid_input",
          message: "Request body must be valid JSON",
          status: 400,
        });
      }
    }
  }

  // Path params always take precedence over query/body keys so callers cannot
  // spoof route parameters (e.g. :dialogId, :jobId) via request payload.
  if (routeParams && isPlainRecord(raw)) {
    return { ...raw, ...routeParams };
  }
  return raw;
}

export type ApiTokenAuthenticator = (
  token: string,
  req: Request,
) => Promise<{ userId: string } | null> | { userId: string } | null;

async function resolveContextFromRequest(
  req: Request,
  authMode: ApiAuthMode,
  authenticateToken?: ApiTokenAuthenticator,
): Promise<ApiContext> {
  const requestId = req.headers.get("x-request-id") || nextRequestId();
  const token = extractApiAuthToken(req.headers);

  if (authMode === "none") {
    return {
      requestId,
      ...(token ? { token } : {}),
    };
  }

  if (!token) {
    if (authMode === "required") {
      throw createApiError({
        code: "unauthorized",
        message: "Authentication required",
        status: 401,
      });
    }
    return { requestId };
  }

  if (!authenticateToken) {
    if (authMode === "required") {
      throw createApiError({
        code: "internal",
        message: "Route requires authentication but no token authenticator was configured",
        status: 500,
      });
    }
    return { requestId, token };
  }

  let resolved: { userId: string } | null = null;
  try {
    resolved = await authenticateToken(token, req);
  } catch (error) {
    const authorityResponse = authorityRequestErrorResponse(error);
    if (authorityResponse) throw error;
    if (isApiError(error)) {
      if (authMode === "optional" && error.code === "unauthorized") {
        return { requestId };
      }
      throw error;
    }
    const errCode = typeof (error as { code?: unknown })?.code === "string"
      ? (error as { code: string }).code
      : "";
    if (errCode === "unauthorized") {
      if (authMode === "required") {
        throw createApiError({
          code: "unauthorized",
          message: "Invalid or expired authentication token",
          status: 401,
        });
      }
      return { requestId };
    }
    // Non-unauthorized failures (e.g. AuthStoreFailureError / disk I/O) must propagate as 5xx, never 401.
    throw createApiError({
      code: "internal",
      message: "Authentication service unavailable",
      status: 500,
    });
  }

  if (!resolved?.userId) {
    if (authMode === "required") {
      throw createApiError({
        code: "unauthorized",
        message: "Invalid or expired authentication token",
        status: 401,
      });
    }
    return { requestId };
  }

  return {
    requestId,
    token,
    userId: resolved.userId,
  };
}

function normalizedError(error: unknown) {
  if (isApiError(error)) return error;
  return createApiError({
    code: "internal",
    message: toErrorMessage(error),
    status: 500,
  });
}

export type ApiRouteEntry = Partial<Record<ApiMethod, ApiLegacyRouteHandler>> & {
  OPTIONS?: () => Response;
};

export interface CreateApiRouteOptions {
  enableCors?: boolean;
  authenticateToken?: ApiTokenAuthenticator;
  /** Maximum accepted JSON request body size in bytes (defaults to 16 MiB; pass Infinity to disable). */
  maxBodyBytes?: number;
}

export function createApiRoute<TInput, TOutput>(
  procedure: ApiProcedure<TInput, TOutput>,
  options: CreateApiRouteOptions = {}
): ApiRouteEntry {
  const enableCors = options.enableCors ?? true;
  const authMode: ApiAuthMode = procedure.auth ?? "none";
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_API_BODY_BYTES;
  if (Number.isNaN(maxBodyBytes) || maxBodyBytes < 0) {
    throw new RangeError("maxBodyBytes must be a non-negative number or Infinity");
  }

  const handler = async (
    req: Request,
    params?: Record<string, string>,
  ): Promise<Response> => {
    try {
      // Authenticate BEFORE parsing/validating input when auth is required so
      // unauthenticated callers never probe input schemas or business state.
      const context = await resolveContextFromRequest(
        req,
        authMode,
        options.authenticateToken,
      );

      const routeParams = resolveRouteParams(req, params);
      const rawInput = await parseInput(req, procedure.method, routeParams, maxBodyBytes);
      const input = safeParse(procedure.input, rawInput);
      if (!input.success) {
        const error = createApiError({
          code: "invalid_input",
          message: "Request input failed validation",
          status: 400,
          details: { issues: sanitizeValidationIssues(input.issues) },
        });
        return json(
          { ok: false, error: serializeApiError(error) },
          error.status,
          enableCors
        );
      }

      const result = await procedure.handler({
        input: input.output,
        context,
        request: req,
      });

      if (!result.ok) {
        return json(
          { ok: false, error: serializeApiError(result.error) },
          result.error.status,
          enableCors
        );
      }

      const output = safeParse(procedure.output, result.data);
      if (!output.success) {
        const error = createApiError({
          code: "invalid_output",
          message: "Handler output failed validation",
          status: 500,
          details: { issues: sanitizeValidationIssues(output.issues) },
        });
        return json(
          { ok: false, error: serializeApiError(error) },
          error.status,
          enableCors
        );
      }

      return json({ ok: true, data: output.output }, 200, enableCors);
    } catch (error) {
      const authorityResponse = authorityRequestErrorResponse(error);
      if (authorityResponse) return authorityResponse;
      const apiError = normalizedError(error);
      return json(
        { ok: false, error: serializeApiError(apiError) },
        apiError.status,
        enableCors
      );
    }
  };

  return {
    [procedure.method]: handler,
    OPTIONS: () =>
      new Response(null, {
        status: 204,
        headers: {
          ...(enableCors ? CORS_HEADERS : {}),
          "Access-Control-Allow-Methods": `${procedure.method}, OPTIONS`,
          "Access-Control-Max-Age": CORS_MAX_AGE,
        },
      }),
  };
}

export type ApiLegacyRouteHandler = (
  req: Request,
  params?: Record<string, string>,
) => Response | Promise<Response>;

export interface ApiLegacyRouteConfig {
  path: string;
  handlers: Partial<Record<ApiMethod, ApiLegacyRouteHandler>>;
  allowedMethods?: ApiMethod[];
  corsHeaders?: Record<string, string>;
  enableCors?: boolean;
  wrapCorsResponses?: boolean;
}

const withCorsResponseHeaders = (
  handler: ApiLegacyRouteHandler,
  corsHeaders: Record<string, string>
): ApiLegacyRouteHandler => {
  return async (req: Request) => {
    const response = await handler(req);
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(corsHeaders)) {
      if (!headers.has(key)) {
        headers.set(key, value);
      }
    }

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
};

const withAuthorityErrorHandling = (
  handler: ApiLegacyRouteHandler
): ApiLegacyRouteHandler => {
  return async (req: Request) => {
    try {
      return await handler(req);
    } catch (error) {
      const authorityResponse = authorityRequestErrorResponse(error);
      if (authorityResponse) return authorityResponse;
      throw error;
    }
  };
};

export function createApiRouteFamily(
  configs: ApiLegacyRouteConfig[]
): Record<string, ApiRouteEntry> {
  return Object.fromEntries(
    configs.map((config) => {
      const enableCors = config.enableCors ?? true;
      const corsHeaders = config.corsHeaders ?? CORS_HEADERS;
      const handlers = Object.fromEntries(
        Object.entries(config.handlers).map(([method, handler]) => {
          if (!handler) return [method, handler];
          const guarded = withAuthorityErrorHandling(handler);
          return [
            method,
            config.wrapCorsResponses
              ? withCorsResponseHeaders(guarded, corsHeaders)
              : guarded,
          ];
        })
      );
      const methods = config.allowedMethods ?? [
        ...(Object.keys(config.handlers) as ApiMethod[]),
        "OPTIONS",
      ];
      return [
        config.path,
        {
          ...handlers,
          OPTIONS: () =>
            new Response(null, {
              status: 204,
              headers: {
                ...(enableCors ? corsHeaders : {}),
                "Access-Control-Allow-Methods": methods.join(", "),
                "Access-Control-Max-Age":
                  corsHeaders["Access-Control-Max-Age"] ?? CORS_MAX_AGE,
              },
            }),
        },
      ];
    })
  );
}
