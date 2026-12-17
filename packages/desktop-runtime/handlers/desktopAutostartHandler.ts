import { toErrorMessage } from "core/errorMessage";
import {
  getDesktopAutostartStatus,
  setDesktopAutostart,
  type DesktopAutostartDeps,
  type DesktopAutostartStatus,
  type DesktopAutostartUpdateInput,
  type DesktopAutostartUpdateResult,
} from "core/desktop/desktopAutostart";
import { isTrustedDesktopSameOriginRequest } from "../desktopRequestTrust";

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: JSON_HEADERS,
  });

const notDesktopResponse = () =>
  json({ error: "Desktop autostart is only available inside Nolo Desktop." }, 404);

const forbiddenResponse = () =>
  json({ error: "Forbidden: trusted desktop same-origin required" }, 403);

export type DesktopAutostartHandlerDeps = {
  isDesktopMode?: () => boolean;
  isTrustedRequest?: (req: Request) => boolean;
  getStatus?: (deps?: DesktopAutostartDeps) => DesktopAutostartStatus;
  updateAutostart?: (
    input: DesktopAutostartUpdateInput,
    deps?: DesktopAutostartDeps,
  ) => DesktopAutostartUpdateResult;
  autostartDeps?: () => DesktopAutostartDeps;
};

export function createDesktopAutostartHandlers(deps: DesktopAutostartHandlerDeps = {}) {
  const isDesktopMode = deps.isDesktopMode ?? (() => process.env.NOLO_DESKTOP === "1");
  const isTrustedRequest = deps.isTrustedRequest ?? isTrustedDesktopSameOriginRequest;
  const getStatus = deps.getStatus ?? getDesktopAutostartStatus;
  const updateAutostart = deps.updateAutostart ?? setDesktopAutostart;
  const resolveDeps = deps.autostartDeps ?? (() => ({ env: process.env }));

  const handleGet = async (req: Request): Promise<Response> => {
    if (!isDesktopMode()) return notDesktopResponse();
    if (!isTrustedRequest(req)) return forbiddenResponse();

    try {
      return json(getStatus(resolveDeps()));
    } catch (error) {
      return json({ error: toErrorMessage(error) }, 500);
    }
  };

  const handlePost = async (req: Request): Promise<Response> => {
    if (!isDesktopMode()) return notDesktopResponse();
    if (!isTrustedRequest(req)) return forbiddenResponse();

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }

    if (!rawBody || typeof rawBody !== "object") {
      return json({ error: "Invalid JSON body" }, 400);
    }

    const body = rawBody as { enabled?: unknown; startMinimized?: unknown };
    if (typeof body.enabled !== "boolean") {
      return json({ error: "Field 'enabled' must be a boolean" }, 400);
    }
    if (body.startMinimized !== undefined && typeof body.startMinimized !== "boolean") {
      return json({ error: "Field 'startMinimized' must be a boolean" }, 400);
    }

    try {
      const result = updateAutostart(
        {
          enabled: body.enabled,
          ...(body.startMinimized !== undefined
            ? { startMinimized: body.startMinimized }
            : {}),
        },
        resolveDeps(),
      );
      if (!result.ok) {
        const status = result.status.supported ? 500 : 400;
        return json({ ...result.status, error: result.error }, status);
      }
      return json(result.status, 200);
    } catch (error) {
      return json({ error: toErrorMessage(error) }, 500);
    }
  };

  return {
    handleDesktopAutostartGet: handleGet,
    handleDesktopAutostartPost: handlePost,
  };
}

const defaultHandlers = createDesktopAutostartHandlers();

export const handleDesktopAutostartGet = defaultHandlers.handleDesktopAutostartGet;
export const handleDesktopAutostartPost = defaultHandlers.handleDesktopAutostartPost;
