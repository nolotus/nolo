import { toErrorMessage } from "core/errorMessage";
import { getProcessRegistry } from "../../agent-runtime/processRegistry";
import { isTrustedDesktopSameOriginRequest } from "../desktopRequestTrust";
import { verifyDesktopHostIpcToken } from "../desktopHostIpcClient";

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
};

export const MAX_PROCESS_QUERY_TASK_IDS = 50;
export const MAX_PROCESS_QUERY_TASK_ID_CHARS = 200;
export const MAX_PROCESS_QUERY_RAW_ENTRIES = 200;

type ProcessRegistryLike = Pick<
  ReturnType<typeof getProcessRegistry>,
  "listBackground" | "kill" | "stopAll"
>;

type HandlerDeps = {
  env?: Record<string, string | undefined>;
  getRegistry?: () => ProcessRegistryLike;
  isPidAlive?: (pid: number) => boolean;
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: JSON_HEADERS,
  });

const defaultIsPidAlive = (pid: number): boolean => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // 只有 ESRCH 能证明「确实不存在」。EPERM（别人的进程）以及其它
    // 偶发错误都按「未知」处理：宁可保留一条待确认的条目，也不要把
    // 真实运行的进程隐藏掉。
    return (err as { code?: string })?.code !== "ESRCH";
  }
};

export function sanitizeProcessQueryTaskIds(requested: unknown): string[] {
  const rawRequested = Array.isArray(requested)
    ? requested.slice(0, MAX_PROCESS_QUERY_RAW_ENTRIES)
    : [];
  return Array.from(
    new Set(
      rawRequested.filter(
        (id: unknown): id is string =>
          typeof id === "string" &&
          id.length > 0 &&
          id.length <= MAX_PROCESS_QUERY_TASK_ID_CHARS,
      ),
    ),
  ).slice(0, MAX_PROCESS_QUERY_TASK_IDS);
}

function authorizeDesktopProcessRequest(
  req: Request,
  env: Record<string, string | undefined>,
): Response | null {
  if (env.NOLO_DESKTOP !== "1") {
    return json(
      { error: "Desktop process endpoints are only available inside Nolo Desktop." },
      404,
    );
  }
  if (!isTrustedDesktopSameOriginRequest(req, env)) {
    return json({ error: "Forbidden: trusted desktop same-origin required" }, 403);
  }
  if (!verifyDesktopHostIpcToken(req, env)) {
    return json({ error: "Forbidden: valid desktop host IPC token required" }, 403);
  }
  return null;
}

export async function handleDesktopProcessesQueryPost(
  req: Request,
  deps: HandlerDeps = {},
): Promise<Response> {
  const env = deps.env ?? process.env;
  const authError = authorizeDesktopProcessRequest(req, env);
  if (authError) return authError;

  let body: { taskIds?: unknown };
  try {
    body = (await req.json()) as { taskIds?: unknown };
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const taskIds = sanitizeProcessQueryTaskIds(body?.taskIds);
  const wanted = new Set(taskIds);
  const isPidAlive = deps.isPidAlive ?? defaultIsPidAlive;

  try {
    const registry = (deps.getRegistry ?? getProcessRegistry)();
    const alive = registry
      .listBackground()
      .filter(
        (proc) =>
          proc.status === "running" &&
          wanted.has(proc.taskId) &&
          isPidAlive(proc.pid),
      )
      .map((proc) => proc.taskId);
    return json({ ok: true, alive, queriedTaskIds: taskIds });
  } catch (error) {
    return json({ error: toErrorMessage(error) }, 500);
  }
}

export async function handleDesktopProcessesControlPost(
  req: Request,
  deps: HandlerDeps = {},
): Promise<Response> {
  const env = deps.env ?? process.env;
  const authError = authorizeDesktopProcessRequest(req, env);
  if (authError) return authError;

  let body: { action?: unknown; pid?: unknown };
  try {
    body = (await req.json()) as { action?: unknown; pid?: unknown };
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const action = body?.action;
  if (action !== "stop-process" && action !== "stop-all") {
    return json({ error: "Unsupported process control action" }, 400);
  }

  if (action === "stop-process") {
    if (
      typeof body?.pid !== "number" ||
      !Number.isInteger(body.pid) ||
      body.pid <= 0
    ) {
      return json({ error: "stop-process requires a positive integer pid" }, 400);
    }
  }

  try {
    const registry = (deps.getRegistry ?? getProcessRegistry)();
    if (action === "stop-process") {
      registry.kill(body.pid as number);
    } else {
      // Mirrors /stop all: user-initiated bulk stop targets background
      // tasks only. Transient foreground envelopes stay owned by their
      // foreground runner; the process-exit fallback (plain stopAll())
      // still kills everything.
      registry.stopAll(undefined, {
        includePersist: true,
        backgroundOnly: true,
      });
    }
    return json({ ok: true, action });
  } catch (error) {
    return json({ error: toErrorMessage(error) }, 500);
  }
}
