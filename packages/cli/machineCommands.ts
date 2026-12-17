import { hasCliFlag as hasFlag, readCliOption as readOption } from "./cliParseArgs";
import { t } from "./i18n";
import type { MachineHeartbeat } from "connector/protocol";
import { isRecord } from "core/isRecord";
import { normalizeServerOrigin } from "core/serverOrigin";
import { asTrimmedString } from "core/trimmedString";
import { CORE_DRAIN_REASON } from "core/drainReason";
import { parsePositiveFiniteNumberOrFallback } from "core/positiveFiniteNumberOrFallback";
import type { CliFetchImpl } from "./cliFetch";
import { detectMachineInfo } from "connector/machineInfo";
import { DEFAULT_NOLO_SERVER_URL } from "./defaultServer";
import {
  buildMachinePermissionPromptBlock,
  resolveMachineRunPermissionPolicy,
} from "../ai/agent/machineRunPermissions";
import {
  MAX_CONNECTOR_TIMER_DELAY_MS,
  clampConnectorTimerDelayMs,
  resolveConnectorWebSocketTarget,
} from "./connectorWebSocketTarget";
import {
  CONNECTOR_LOCK_CORRUPT_RECLAIM_SECONDS,
  acquireConnectorInstanceLock,
  clearConnectorAlive,
  withConnectorAliveSignal,
} from "./connectorInstanceLock";
import {
  checkConnectorWorkspaceLinks,
  runMachineDaemonCommand,
} from "./machineDaemonCommands";
import {
  handleConnectorRunMessage,
  type LocalCliExecutor,
} from "./machineWsRunDispatch";
import {
  createMachineToolInvokeHandlers,
  type MachineToolGrants,
} from "./machineToolInvokeDispatch";
import type { AttachedExecutionClientBridge } from "./attachedExecutionClientBridge";
import {
  defaultConnectWebSocket,
  runHeartbeatLoop as defaultRunHeartbeatLoop,
  runMachineWsSession,
  type ConnectorWebSocketOptions,
  type HeartbeatLoopOptions,
} from "./machineWsSession";
export {
  formatMachineStatus,
  runMachineStatusCommand,
  type MachineSummary,
} from "./machineStatusCommands";

type EnvLike = Record<string, string | undefined>;
type OutputLike = { write(chunk: string): unknown };

// WS 消息 demux：tool.invoke（机器工具路由 v1，只读）优先识别；其余帧
// （agent.run / agent.run.cancel / connector.keepalive 等）原样交给
// handleConnectorRunMessage。send 直接复用会话注入的 sender，回包
// 格式由各自的 handler 决定（tool.invoke → tool.result）。
export type MachineWsMessageDemuxHandlers = {
  toolInvoke: {
    handleToolInvokeMessage: (
      message: string,
      send: (message: string) => void
    ) => Promise<string | null>;
  };
  attachedExecution?: Pick<AttachedExecutionClientBridge, "handleWsMessage">;
};

export async function handleMachineWsMessageDemux(
  message: string,
  send: (message: string) => void,
  handlers: MachineWsMessageDemuxHandlers,
  runConnectorMessage: () => Promise<void>
) {
  if (handlers.attachedExecution) {
    try {
      const handled = await handlers.attachedExecution.handleWsMessage(message, send);
      if (handled) return;
    } catch {
      // execution.* 桥接器兜底吞错，绝不让单条帧击穿 WS 会话。
    }
  }
  try {
    const toolResult = await handlers.toolInvoke.handleToolInvokeMessage(message, send);
    if (toolResult !== null) return;
  } catch {
    // tool.invoke 分支自身保证不抛（畸形帧/执行错误都已折算成 tool.result error）；
    // 这里兜底吞掉，绝不让单条消息击穿 WS 会话。
  }
  await runConnectorMessage();
}

// 本机工具授权配置的来源：仅认 env.NOLO_MACHINE_TOOL_GRANTS（JSON 对象）。
// 畸形值（JSON.parse 失败 / 结果不是对象）一律忽略并 warn，不退出——授权是
// 可选叠加项，坏配置不该让 connector 起不来。规范化（逐条校验/丢弃畸形条目）
// 由服务端 parseHandshakeToolGrants 负责，本机只做透传。
//
// 注意两点权衡：
// ① 改授权后需重启 connector 才生效——凭据只在 WS 握手时读一次 env，运行中
//    改环境变量不会热更新；
// ② 该参数会出现在服务端连接日志中（URL 查询参数会进访问/连接日志），
//    属已知权衡：授权配置不是密钥，接受其被记录。
export function readMachineToolGrants(env: EnvLike): Record<string, unknown> | undefined {
  const raw = env.NOLO_MACHINE_TOOL_GRANTS?.trim();
  if (!raw) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    // L5：同一份畸形配置在同一进程里会被读两遍（connector 启动时读一次挂到握手
    // URL 上，创建机器侧 handlers 时再读一次），两次都 warn 会打出一模一样的两条
    // 告警 → 按「原始值 + 失败形态」去重，只告警一次。
    warnMalformedMachineToolGrantsOnce(
      `json:${raw}`,
      `[nolo] NOLO_MACHINE_TOOL_GRANTS is not valid JSON, ignoring it: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return undefined;
  }

  if (!isRecord(parsed)) {
    warnMalformedMachineToolGrantsOnce(
      `shape:${raw}`,
      "[nolo] NOLO_MACHINE_TOOL_GRANTS must be a JSON object, ignoring it"
    );
    return undefined;
  }

  return parsed;
}

/**
 * L5：畸形 grants 的告警在同一进程内只发一次。
 *
 * 去重键是「原始字符串 + 失败形态」：内容不同的畸形配置仍会各自告警（不是永久静默），
 * 未配置 / 空白一如既往静默跳过。
 */
const warnedMalformedMachineToolGrants = new Set<string>();

function warnMalformedMachineToolGrantsOnce(dedupeKey: string, message: string): void {
  if (warnedMalformedMachineToolGrants.has(dedupeKey)) return;
  warnedMalformedMachineToolGrants.add(dedupeKey);
  console.warn(message);
}

/**
 * 仅测试用：清空畸形 grants 的告警去重表（NIT3）。
 *
 * 去重状态是进程级模块状态：测试若不显式重置，就会隐式依赖「此前没有用例用过同一份
 * 畸形值」——同一个原始值被两个用例复用时，后者的告警计数断言会被静默吞掉。
 */
export function __resetMalformedMachineToolGrantsWarningsForTests(): void {
  warnedMalformedMachineToolGrants.clear();
}

// Advertise strict-cwd protocol support independently of optional tool grants.
function appendConnectorCapabilitiesToWsUrl(
  wsUrl: string,
  grants: Record<string, unknown> | undefined
): string {
  const target = new URL(wsUrl);
  target.searchParams.set("strictWorkspaceCwd", "1");
  if (grants) target.searchParams.set("toolGrants", JSON.stringify(grants));
  return target.toString();
}

type MachineCommandDeps = {
  env?: EnvLike;
  output?: OutputLike;
  signal?: AbortSignal;
  cliEntrypointPath?: string;
  maxConnectorAttempts?: number;
  enableLocalAutomationScheduler?: boolean;
  scriptDir?: string;
  createLocalAutomationScheduler?: typeof import("./automation/localAutomationRuntime").createConnectorLocalAutomationScheduler;
  sleep?: (ms: number) => Promise<void>;
  fetchImpl?: CliFetchImpl;
  machineInfo?: () => MachineHeartbeat;
  runHeartbeatLoop?: (options: HeartbeatLoopOptions) => Promise<void>;
  connectWebSocket?: (url: string, options: ConnectorWebSocketOptions) => Promise<void>;
  executeCli?: LocalCliExecutor;
  attachedExecution?: Pick<AttachedExecutionClientBridge, "handleWsMessage">;
  validateWorkspaceLinks?: (cwd: string) => string[] | Promise<string[]>;
  spawnDaemon?: (args: {
    cmd: string[];
    cwd: string;
    env: EnvLike;
    logPath: string;
  }) => { pid?: number };
  /** 单实例锁 / 存活信号的 home 目录（测试隔离用；默认用 `~/.nolo` 或 `$NOLO_HOME`）。 */
  connectorHomeDir?: string;
};

function resolveAuthToken(env: EnvLike) {
  return env.AUTH_TOKEN || env.AUTH || "";
}

function writeAuthMissing(output: OutputLike) {
  output.write(
    `${t("cliMachineAuthMissing")}\n`
  );
}



function resolveConnectServerUrl(args: string[], env: EnvLike) {
  const fromFlag = readOption(args, "--server-url") || readOption(args, "--server");
  const raw = fromFlag || env.NOLO_SERVER || env.BASE_URL || DEFAULT_NOLO_SERVER_URL;
  return String(raw).replace(/\/+$|\s+$/g, "").replace(/\/+$/g, "").replace(/\s+$/g, "");
}

function resolveConnectAuthToken(args: string[], env: EnvLike) {
  return readOption(args, "--machine-key") || readOption(args, "--token") || resolveAuthToken(env);
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function sleepWithAbort(ms: number, sleep: (ms: number) => Promise<void>, signal?: AbortSignal) {
  if (!signal) {
    await sleep(ms);
    return;
  }
  if (signal.aborted) return;
  if (sleep === defaultSleep) {
    await new Promise<void>((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    return;
  }
  let onAbort: (() => void) | undefined;
  try {
    await Promise.race([
      sleep(ms),
      new Promise<void>((resolve) => {
        onAbort = () => resolve();
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } finally {
    if (onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

function resolveConnectorReconnectDelayMs(env: EnvLike) {
  const rawValue = env.NOLO_CONNECT_RECONNECT_MS;
  // 未设置/空串必须走默认 5s：`Number("")` 是 0（不是 NaN），旧写法会让「未配置」
  // 落进 `raw >= 0` 分支得到 0ms —— 服务器不可用时变成紧密重连风暴，而注释却
  // 承诺 5000。显式 "0" 仍表示立即重连。
  if (rawValue === undefined || rawValue.trim() === "") return 5_000;
  const raw = Number(rawValue);
  if (!Number.isFinite(raw) || raw < 0) return 5_000;
  // 上界夹取（与其余 connector 定时器 env 同源）：Node/Bun 把 >2^31-1 的 delay
  // 夹到 1ms，超大值会反向变成「立即重连风暴」。0 仍表示立即重连，故只夹上界。
  return Math.min(raw, MAX_CONNECTOR_TIMER_DELAY_MS);
}

// 心跳必须有界（2026-10-XX connector 静默卡死）：裸 fetch 对不响应的服务器
// 永远不 settle，心跳循环的 `await sendHeartbeat()` 就永远挂住，进而把整个
// WS session 连同外层重连循环一起钉死（进程活着、无 socket、不重连）。
// 同时用 AbortSignal 取消底层连接 + Promise.race 兜底：即使 fetchImpl 忽略
// signal（测试 stub / 运行时怪癖），await 也一定在 timeoutMs 内 settle。
const DEFAULT_CONNECTOR_HEARTBEAT_TIMEOUT_MS = 10_000;

export function resolveConnectorHeartbeatTimeoutMs(env: EnvLike) {
  return clampConnectorTimerDelayMs(
    parsePositiveFiniteNumberOrFallback(
      env.NOLO_CONNECT_HEARTBEAT_TIMEOUT_MS,
      DEFAULT_CONNECTOR_HEARTBEAT_TIMEOUT_MS,
    ),
  );
}

export async function postMachineHeartbeat(args: {
  fetchImpl: CliFetchImpl;
  serverUrl: string;
  authToken: string;
  machine: MachineHeartbeat;
  timeoutMs: number;
}): Promise<void> {
  const { fetchImpl, serverUrl, authToken, machine, timeoutMs } = args;
  const controller = new AbortController();
  const startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(
        new Error(
          `heartbeat timed out after ${Date.now() - startedAt}ms (NOLO_CONNECT_HEARTBEAT_TIMEOUT_MS=${timeoutMs})`,
        ),
      );
    }, timeoutMs);
  });

  try {
    const res = await Promise.race([
      fetchImpl(`${serverUrl}/api/machines/heartbeat`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${authToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(machine),
        signal: controller.signal,
      }),
      timeoutPromise,
    ]);

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status}\n${text}`);
    }
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function defaultExecuteCli(
  provider: string,
  prompt: string,
  options: {
    model?: string;
    timeout?: number;
    signal?: AbortSignal;
    cwd?: string;
    yolo?: boolean;
    env?: EnvLike;
    reasoningEffort?: "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
  }
) {
  const { executeCli } = await import("ai/agent/cliExecutor");
  return executeCli(provider as any, prompt, options);
}

async function defaultExecuteAgyAcp(
  sessionKey: string,
  userInput: string,
  options: Parameters<typeof import("ai/agent/cliExecutor").executeAgyAcpDirectTurn>[2],
) {
  const { executeAgyAcpDirectTurn } = await import("ai/agent/cliExecutor");
  return executeAgyAcpDirectTurn(sessionKey, userInput, options);
}

async function defaultExecuteAgyAcpOneShot(
  userInput: string,
  options: Parameters<typeof import("ai/agent/cliExecutor").executeAgyAcpOneShot>[1],
) {
  const { executeAgyAcpOneShot } = await import("ai/agent/cliExecutor");
  return executeAgyAcpOneShot(userInput, options);
}

async function defaultExecuteClaudeStreamJson(
  sessionKey: string,
  userInput: string,
  options: Parameters<typeof import("ai/agent/cliExecutor").executeClaudeStreamJson>[2],
) {
  const { executeClaudeStreamJson } = await import("ai/agent/cliExecutor");
  return executeClaudeStreamJson(sessionKey, userInput, options);
}

async function defaultExecuteClaudeStreamJsonOneShot(
  userInput: string,
  options: Parameters<typeof import("ai/agent/cliExecutor").executeClaudeStreamJsonOneShot>[1],
) {
  const { executeClaudeStreamJsonOneShot } = await import("ai/agent/cliExecutor");
  return executeClaudeStreamJsonOneShot(userInput, options);
}

async function defaultExecuteCodexAppServer(
  sessionKey: string,
  userInput: string,
  options: Parameters<typeof import("ai/agent/cliExecutor").executeCodexAppServer>[2],
) {
  const { executeCodexAppServer } = await import("ai/agent/cliExecutor");
  return executeCodexAppServer(sessionKey, userInput, options);
}

async function defaultExecuteCodexAppServerOneShot(
  userInput: string,
  options: Parameters<typeof import("ai/agent/cliExecutor").executeCodexAppServerOneShot>[1],
) {
  const { executeCodexAppServerOneShot } = await import("ai/agent/cliExecutor");
  return executeCodexAppServerOneShot(userInput, options);
}

async function defaultExecuteCliStreaming(
  provider: Parameters<typeof import("ai/agent/cliExecutor").executeCliStreaming>[0],
  prompt: string,
  options: Parameters<typeof import("ai/agent/cliExecutor").executeCliStreaming>[2],
) {
  const { executeCliStreaming } = await import("ai/agent/cliExecutor");
  return executeCliStreaming(provider, prompt, options);
}

function detectLaunchableMachineInfo() {
  return detectMachineInfo({ probeLaunchable: true });
}

function buildConnectorCliPrompt(
  agentConfig: any,
  userInput: string,
  _bridgeArgs?: {
    agentKey: string;
    runtimeContext: any;
  },
  permissionPolicy?: ReturnType<typeof resolveMachineRunPermissionPolicy>
) {
  const policy = permissionPolicy ?? resolveMachineRunPermissionPolicy(agentConfig);
  return [
    asTrimmedString(agentConfig?.prompt),
    buildMachinePermissionPromptBlock(policy),
    `--- User task ---\n${userInput}`,
  ].filter(Boolean).join("\n\n");
}

export async function runMachineConnectCommand(
  args: string[],
  deps: MachineCommandDeps = {}
) {
  const env = deps.env ?? process.env;
  const output = deps.output ?? process.stdout;
  if (hasFlag(args, "--watch")) {
    output.write(
      "[nolo] `nolo connect --watch` has been removed; `nolo connect` now uses WebSocket by default.\n"
    );
    return 1;
  }

  const authToken = resolveConnectAuthToken(args, env);
  if (!authToken) {
    writeAuthMissing(output);
    return 1;
  }

  const serverUrl = resolveConnectServerUrl(args, env);
  const fetchImpl = deps.fetchImpl ?? fetch;

  if (hasFlag(args, "--daemon") || hasFlag(args, "--background")) {
    return runMachineDaemonCommand({
      env,
      output,
      cliEntrypointPath: deps.cliEntrypointPath,
      validateWorkspaceLinks: deps.validateWorkspaceLinks,
      spawnDaemon: deps.spawnDaemon,
      connectorHomeDir: deps.connectorHomeDir,
    });
  }

  const machine = (deps.machineInfo ?? detectLaunchableMachineInfo)();
  const machineId = machine.machineId;
  const sendHeartbeatBase = () =>
    postMachineHeartbeat({
      fetchImpl,
      serverUrl,
      authToken,
      machine,
      timeoutMs: resolveConnectorHeartbeatTimeoutMs(env),
    });

  // `--ws` kept as a backward-compatible no-op flag; `nolo connect` now always uses WebSocket.
  void hasFlag(args, "--ws");
  const validateWorkspaceLinks = deps.validateWorkspaceLinks ?? (() => []);
  if (!(await checkConnectorWorkspaceLinks(process.cwd(), output, validateWorkspaceLinks))) {
    return 1;
  }
  // 单实例互斥（2026-10-27 事故）：同一台机器同时只允许一个 connector。锁用
  // O_EXCL 原子创建，两个进程同时起只有一个能拿到；已有存活实例时直接拒绝
  // 启动并打印它的 pid——避免两进程互相把对方的 WS 连接踢下线。
  const instanceLock = acquireConnectorInstanceLock({
    machineId,
    homeDir: deps.connectorHomeDir,
    noloHome: env.NOLO_HOME,
    kind: "ws",
  });
  if (!instanceLock.ok) {
    // pid=0 = 锁文件读不出有效 pid：要么另一个 connector 正在启动（写锁内容的窗口
    // 里，文件还是 0 字节），要么锁文件损坏。两种情况都必须 fail-closed：拒绝启动。
    const owner = instanceLock.pid > 0 ? `pid=${instanceLock.pid}` : "owner pid unknown";
    output.write(
      `[nolo] A connector for this machine is already running (${owner}). ` +
        `Do not start two connectors at the same time — stop the running one first ` +
        `(or check whether it is still healthy) before starting a new one.\n`
    );
    return 3;
  }
  if (instanceLock.reclaimed === "corrupt") {
    // 接管了一个「读不出有效 pid 且已过期」的坏锁：这通常来自上一次 connector 在写
    // 锁内容的途中崩溃。留一行日志，便于事后判断是不是反复发生。
    output.write(
      `[nolo] Reclaimed a corrupt connector lock (no readable pid, older than ` +
        `${CONNECTOR_LOCK_CORRUPT_RECLAIM_SECONDS}s) — a previous connector likely ` +
        `crashed while writing it.\n`
    );
  }
  // 心跳成功才更新存活信号（给外部观察者用的 epoch 时间戳）。
  const sendHeartbeat = withConnectorAliveSignal(sendHeartbeatBase, {
    machineId,
    homeDir: deps.connectorHomeDir,
    noloHome: env.NOLO_HOME,
  });
  let localScheduler: ReturnType<NonNullable<MachineCommandDeps["createLocalAutomationScheduler"]>> | undefined;
  try {
      const runtimeServerUrl = env.NOLO_CONNECT_RUNTIME_SERVER_URL || env.NOLO_RUNTIME_SERVER_URL || serverUrl;
      if (deps.enableLocalAutomationScheduler !== false && env.NOLO_DISABLE_LOCAL_AUTOMATION_SCHEDULER !== "1" && !deps.signal?.aborted) {
        const createScheduler = deps.createLocalAutomationScheduler ??
          (await import("./automation/localAutomationRuntime")).createConnectorLocalAutomationScheduler;
        localScheduler = createScheduler({
          // Prefer the profile bearer for local ownership. Only fall back to
          // the connector credential if the profile has no bearer of its own.
          env: { ...env, AUTH_TOKEN: env.AUTH_TOKEN || env.AUTH || authToken, NOLO_SERVER: runtimeServerUrl, NOLO_SERVER_URL: runtimeServerUrl },
          scriptDir: deps.scriptDir ?? process.cwd(),
          output: { write: chunk => output.write(chunk), writeErr: chunk => output.write(chunk) },
          signal: deps.signal,
        });
        localScheduler.start();
      }
      const maxAttempts = deps.maxConnectorAttempts ?? Infinity;
      const sleep = deps.sleep ?? defaultSleep;
      const reconnectDelayMs = resolveConnectorReconnectDelayMs(env);
      // 本机工具授权配置在本次 connector 启动时定一次（改 env 需重启 connector）。
      const toolGrants = readMachineToolGrants(env);
      // 机器工具路由 v1（只读）：executors 按 daemon 进程建一次（刻意跨 WS
      // 重连存活）；机器路由不挂 readFile 去重 ledger，跨 server 会话重读
      // 文件始终返回真实内容（M3 隔离）。workspaceRoot = daemon 进程 cwd
      // （用户运行 nolo connect 的目录）。
      const toolInvokeHandlers = createMachineToolInvokeHandlers({
        workspaceRoot: process.cwd(),
        // M2 修复：机器侧授权复核与握手上报共用同一来源——本次 `deps.env ??
        // process.env`。grants 快照与 WS URL 上报的那份逐字节相同；未配置时也
        // 显式传 env，工厂不再回落到 process.env（调用方经 deps.env 注入环境时
        // 两端曾不一致）。
        env,
        ...(toolGrants ? { grants: toolGrants as MachineToolGrants } : {}),
      });
      if (!deps.executeCli && !deps.connectWebSocket && !deps.signal?.aborted) {
        void import("ai/agent/cliExecutor")
          .then(({ isAgyAcpSharedDaemonEnabled, prewarmSharedAgyDaemon }) => {
            if (!isAgyAcpSharedDaemonEnabled(env)) return;
            return prewarmSharedAgyDaemon({ cwd: process.cwd(), env, yolo: true });
          })
          .catch(() => {});
      }
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        if (deps.signal?.aborted) {
          return 0;
      }
      const sessionResult = await runMachineWsSession({
        env,
        output,
        signal: deps.signal,
        machine,
        sendHeartbeat,
        runHeartbeatLoop: deps.runHeartbeatLoop ?? defaultRunHeartbeatLoop,
        connectWebSocket: deps.connectWebSocket ?? defaultConnectWebSocket,
        serverUrl,
        authToken,
        resolveConnectorWebSocketTarget: async (options) =>
          appendConnectorCapabilitiesToWsUrl(
            await resolveConnectorWebSocketTarget({
              ...options,
              fetchImpl,
            }),
            toolGrants
          ),
        onMessage: (message, send, sessionSignal) =>
          handleMachineWsMessageDemux(
            message,
            send,
            {
              toolInvoke: toolInvokeHandlers,
              ...(deps.attachedExecution ? { attachedExecution: deps.attachedExecution } : {}),
            },
            () =>
              handleConnectorRunMessage(
                message,
                send,
                deps.executeCli ?? defaultExecuteCli,
                {
                  ...env,
                  NOLO_SERVER: runtimeServerUrl,
                  NOLO_SERVER_URL: runtimeServerUrl,
                  BASE_URL: runtimeServerUrl,
                  AUTH_TOKEN: authToken,
                  NOLO_MACHINE_API_KEY: authToken,
                },
                fetchImpl,
                {
                  buildConnectorCliPrompt,
                  ...(!deps.executeCli
                    ? {
                        executeAgyAcp: defaultExecuteAgyAcp,
                        executeAgyAcpOneShot: defaultExecuteAgyAcpOneShot,
                        executeClaudeStreamJson: defaultExecuteClaudeStreamJson,
                        executeClaudeStreamJsonOneShot: defaultExecuteClaudeStreamJsonOneShot,
                        executeCodexAppServer: defaultExecuteCodexAppServer,
                        executeCodexAppServerOneShot: defaultExecuteCodexAppServerOneShot,
                        executeCliStreaming: defaultExecuteCliStreaming,
                      }
                    : {}),
                },
                sessionSignal
              )
          ),
      });
      const exitCode = sessionResult.exitCode;
      if (exitCode === 2) return 1;
      if (deps.signal?.aborted) {
        return 0;
      }
      if (attempt >= maxAttempts) return exitCode;
      // 服务端 Retry-After 同样可能超大：与本地 env 同一上界夹取，避免
      // setTimeout 把超大 delay 夹到 1ms 反成热循环重连。
      const retryDelayMs = Math.min(
        sessionResult.retryAfterMs ?? reconnectDelayMs,
        MAX_CONNECTOR_TIMER_DELAY_MS
      );
      const reconnectContext =
        sessionResult.reconnectReason === CORE_DRAIN_REASON ? " during core draining" : "";
      output.write(
        `[nolo] Connector websocket disconnected${reconnectContext}. Reconnecting in ${retryDelayMs}ms.\n`
      );
      await sleepWithAbort(retryDelayMs, sleep, deps.signal);
    }
    return 0;
  } finally {
    try { await localScheduler?.stop(); }
    finally {
      instanceLock.release();
      clearConnectorAlive({
        machineId,
        homeDir: deps.connectorHomeDir,
        noloHome: env.NOLO_HOME,
      });
    }
  }
}

