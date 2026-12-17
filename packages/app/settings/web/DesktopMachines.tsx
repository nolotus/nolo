import { useCurrentServer } from "app/settings/storeRuntimeServer";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "app/i18n/react";
import { Navigate } from "app/routing";
import {
  Box as LuBox,
  CircleCheck as LuCircleCheck,
  CircleX as LuCircleX,
  Clock as LuClock,
  Copy as LuCopy,
  Laptop as LuLaptop,
  Play as LuPlay,
  Plus as LuPlus,
  QrCode as LuQrCode,
  RefreshCw as LuRefreshCw,
  Server as LuServer,
  Terminal as LuTerminal,
  Trash2 as LuTrash2,
  X as LuX,
} from "lucide-react";
import Button from "render/web/ui/Button";
import { useToken } from "identity";
import { getIsDesktopApp } from "app/utils/env";
import { startDesktopLocalConnectorFromSession } from "app/utils/desktopLocalConnectorClient";
import { toErrorMessage } from "core/errorMessage";
import { asOptionalTrimmedString } from "core/optionalString";
import { normalizeServerOrigin } from "core/serverOrigin";
import { asTrimmedString } from "core/trimmedString";
import {
  formatMachineTelemetry,
  inferMachineNodeKind,
  projectMachineSummary,
  type MachineNodeKind,
  type MachineResourceTelemetrySummary,
} from "./machineStatus";
import { buildQrSvgPath, encodeQrMatrix } from "./qrSvg";
import { DesktopAutostartSection } from "./DesktopAutostartSection";

type MachineSummary = {
  machineId: string;
  name: string;
  platform: string;
  arch: string;
  capabilities: string[];
  connectorStatus?: "connected" | "disconnected";
  status: "online" | "offline";
  lastSeenAt: number;
  nodeKind?: MachineNodeKind;
  telemetry?: MachineResourceTelemetrySummary;
};

type MachineListResponse = {
  machines?: MachineSummary[];
};

type MachineTokenResponse = {
  ok?: boolean;
  apiKey?: string;
  error?: string;
};

type MobilePairCreateResponse = {
  ok?: boolean;
  code?: string;
  rawCode?: string;
  serverUrl?: string;
  connectUri?: string;
  expiresIn?: number;
  expiresAt?: number;
  error?: string;
};

type MachineSmokeResponse = {
  ok?: boolean;
  machineId?: string;
  cliProvider?: string;
  content?: string;
  model?: string;
  diagnostics?: {
    executable?: string;
    elapsedMs?: number;
  } | null;
  error?: string;
};

type CommandPlatform = "posix" | "windows";
type NodeFilter = "all" | MachineNodeKind;
type SmokeCliProvider = "codex" | "copilot" | "claude" | "agy" | "gemini" | "qoder" | "opencode" | "grok" | "kimi";

const CLI_CAPABILITIES = [
  { key: "codex-cli", label: "Codex", provider: "codex" },
  { key: "copilot-cli", label: "Copilot", provider: "copilot" },
  { key: "claude-code", label: "Claude", provider: "claude" },
  { key: "agy-cli", label: "Antigravity", provider: "agy" },
  { key: "qoder-cli", label: "Qoder", provider: "qoder" },
  { key: "gemini-cli", label: "Gemini", provider: "gemini" },
  { key: "opencode-cli", label: "OpenCode", provider: "opencode" },
  { key: "grok-cli", label: "Grok", provider: "grok" },
  { key: "kimi-cli", label: "Kimi Code", provider: "kimi" },
] satisfies Array<{
  key: string;
  label: string;
  provider: SmokeCliProvider;
}>;

type SmokeState = {
  key: string;
  status: "running" | "success" | "error";
  message: string;
};

const SMOKE_MARKER = "NOLO_MACHINE_SMOKE_OK";
const MACHINE_REFRESH_INTERVAL_MS = 15_000;
const MACHINE_CLOCK_TICK_MS = 5_000;

const NODE_KIND_LABEL: Record<MachineNodeKind, string> = {
  desktop: "桌面端",
  server: "自有服务器",
  sandbox: "沙盒",
};

const SMOKE_PROVIDER_LABEL: Record<SmokeCliProvider, string> = {
  codex: "Codex",
  copilot: "Copilot",
  claude: "Claude",
  agy: "Antigravity",
  qoder: "Qoder",
  gemini: "Gemini",
  kimi: "Kimi Code",
  opencode: "OpenCode",
  grok: "Grok",
};

const SMOKE_SUCCESS_MESSAGES: Record<SmokeCliProvider, string> = {
  codex: "Codex responded successfully.",
  copilot: "Copilot responded successfully.",
  claude: "Claude responded successfully.",
  agy: "Antigravity responded successfully.",
  qoder: "Qoder responded successfully.",
  gemini: "Gemini responded successfully.",
  kimi: "Kimi Code responded successfully.",
  opencode: "OpenCode responded successfully.",
  grok: "Grok responded successfully.",
};

const SMOKE_UNVERIFIED_MESSAGES: Record<SmokeCliProvider, string> = {
  codex: "Codex returned a response, but the content did not contain the expected marker.",
  copilot: "Copilot returned a response, but the content did not contain the expected marker.",
  claude: "Claude returned a response, but the content did not contain the expected marker.",
  agy: "Antigravity returned a response, but the content did not contain the expected marker.",
  qoder: "Qoder returned a response, but the content did not contain the expected marker.",
  gemini: "Gemini returned a response, but the content did not contain the expected marker.",
  kimi: "Kimi Code returned a response, but the content did not contain the expected marker.",
  opencode: "OpenCode returned a response, but the content did not contain the expected marker.",
  grok: "Grok returned a response, but the content did not contain the expected marker.",
};

function errorMessageFromResponse(data: { error?: unknown }, fallback: string) {
  if (typeof data.error === "string") return data.error;
  if (data.error && typeof data.error === "object" && "message" in data.error) {
    const message = (data.error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  return fallback;
}

function formatRelativeSeen(lastSeenAt: number) {
  if (!Number.isFinite(lastSeenAt) || lastSeenAt <= 0) return "unknown";
  const diffMs = Math.max(0, Date.now() - lastSeenAt);
  const diffSeconds = Math.round(diffMs / 1000);
  if (diffSeconds < 60) return "刚刚";
  const diffMinutes = Math.round(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes} 分钟前`;
  const diffHours = Math.round(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours} 小时前`;
  return new Date(lastSeenAt).toLocaleString();
}

function formatSmokeDiagnostics(diagnostics: MachineSmokeResponse["diagnostics"]) {
  if (!diagnostics) return "";
  const parts = [
    asOptionalTrimmedString(diagnostics.executable) ?? null,
    Number.isFinite(diagnostics.elapsedMs)
      ? `${Math.round(Number(diagnostics.elapsedMs))}ms`
      : null,
  ].filter(Boolean);
  return parts.length > 0 ? ` ${parts.join(" · ")}` : "";
}

function statusTone(machine: MachineSummary) {
  if (machine.status !== "online") return "offline";
  if (machine.connectorStatus !== "connected") return "warning";
  return "online";
}

function detectDefaultPlatform(): CommandPlatform {
  if (typeof navigator === "undefined") return "posix";
  const platform = `${navigator.userAgent} ${navigator.platform}`.toLowerCase();
  return platform.includes("windows") || platform.includes("win32") ? "windows" : "posix";
}

function installNoloCli(args: {
  apiKey: string;
  platform: CommandPlatform;
  serverBase: string;
}) {
  if (args.platform === "windows") {
    const escapedServerBase = args.serverBase.replace(/'/g, "''");
    const escapedApiKey = args.apiKey.replace(/'/g, "''");
    const escapedInstallScriptUrl = `${args.serverBase}/api/machines/install.ps1`.replace(/'/g, "''");
    return `powershell -ExecutionPolicy Bypass -Command "& ([ScriptBlock]::Create((Invoke-RestMethod '${escapedInstallScriptUrl}'))) -ServerUrl '${escapedServerBase}' -MachineKey '${escapedApiKey}'"`;
  }

  return `curl -fsSL "${args.serverBase}/api/machines/install.sh" | bash -s -- --server-url "${args.serverBase}" --machine-key "${args.apiKey}"`;
}

function renderNodeIcon(kind: MachineNodeKind) {
  if (kind === "server") return <LuServer size={20} aria-hidden="true" />;
  if (kind === "sandbox") return <LuBox size={20} aria-hidden="true" />;
  return <LuLaptop size={20} aria-hidden="true" />;
}

const DesktopMachines: React.FC = () => {
  const { t } = useTranslation();
  const [machines, setMachines] = useState<MachineSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nodeFilter, setNodeFilter] = useState<NodeFilter>("all");

  // Add node modal state
  const [addNodeModalOpen, setAddNodeModalOpen] = useState(false);
  const [addNodeKind, setAddNodeKind] = useState<MachineNodeKind>("desktop");
  const [machineApiKey, setMachineApiKey] = useState<string | null>(null);
  const [creatingToken, setCreatingToken] = useState(false);
  const [connectCommandError, setConnectCommandError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [commandPlatform, setCommandPlatform] = useState<CommandPlatform>(() => detectDefaultPlatform());

  // Mobile pair QR modal state
  const [mobilePairOpen, setMobilePairOpen] = useState(false);
  const [mobilePairLoading, setMobilePairLoading] = useState(false);
  const [mobilePairError, setMobilePairError] = useState<string | null>(null);
  const [mobilePairData, setMobilePairData] = useState<{
    code: string;
    connectUri: string;
    serverUrl: string;
    expiresAt: number;
  } | null>(null);
  const [copiedPairField, setCopiedPairField] = useState<"code" | "uri" | null>(null);

  // Per-machine collapsible CLI diagnostics state
  const [expandedDiagMachineId, setExpandedDiagMachineId] = useState<string | null>(null);
  const [smokeState, setSmokeState] = useState<SmokeState | null>(null);
  const [disconnectingMachineId, setDisconnectingMachineId] = useState<string | null>(null);
  const [machineClock, setMachineClock] = useState(() => Date.now());
  const [desktopConnectorState, setDesktopConnectorState] = useState<
    "idle" | "starting" | "started" | "skipped" | "error"
  >("idle");
  const [desktopConnectorError, setDesktopConnectorError] = useState<string | null>(null);

  const currentToken = useToken();
  const currentServer = useCurrentServer();
  const isDesktop = getIsDesktopApp();

  const serverBase = useMemo(() => {
    const configured = normalizeServerOrigin(currentServer);
    if (configured) return configured;
    return typeof window !== "undefined" ? window.location.origin : "";
  }, [currentServer]);

  const connectCommand = useMemo(() => {
    if (!machineApiKey) return "";
    const baseCmd = installNoloCli({
      apiKey: machineApiKey,
      platform: commandPlatform,
      serverBase,
    });
    if (addNodeKind === "desktop") return baseCmd;
    return commandPlatform === "windows"
      ? `$env:NOLO_NODE_KIND='${addNodeKind}'; ${baseCmd}`
      : `NOLO_NODE_KIND=${addNodeKind} ${baseCmd}`;
  }, [addNodeKind, commandPlatform, machineApiKey, serverBase]);

  const qrSvg = useMemo(() => {
    if (!mobilePairData?.connectUri) return null;
    try {
      return buildQrSvgPath(encodeQrMatrix(mobilePairData.connectUri), 2);
    } catch {
      return null;
    }
  }, [mobilePairData?.connectUri]);

  const desktopConnectorStatus = useMemo(() => {
    if (!isDesktop) return null;
    if (desktopConnectorState === "starting") {
      return {
        tone: "info",
        icon: <LuClock aria-hidden="true" />,
        title: t("settings.machines.desktopConnector.starting.title", "正在连接本机"),
        message: t(
          "settings.machines.desktopConnector.starting.message",
          "Nolo Desktop 正在用当前登录账号启动本机后台连接。"
        ),
      };
    }
    if (desktopConnectorState === "error") {
      return {
        tone: "warning",
        icon: <LuCircleX aria-hidden="true" />,
        title: t("settings.machines.desktopConnector.error.title", "本机后台连接启动失败"),
        message:
          desktopConnectorError ||
          t(
            "settings.machines.desktopConnector.error.message",
            "可以重试，或点击右上角「添加节点」用终端命令兜底连接。"
          ),
      };
    }
    return null;
  }, [desktopConnectorError, desktopConnectorState, isDesktop, t]);

  const fetchMachines = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(`${serverBase}/api/machines`, {
        method: "GET",
        cache: "no-store",
        headers: { Authorization: `Bearer ${currentToken}` },
      });
      const data = await response.json().catch(() => ({})) as MachineListResponse & { error?: string };
      if (!response.ok) {
        if (isDesktop && response.status === 401) {
          setMachines([]);
          setError(null);
          return;
        }
        throw new Error(errorMessageFromResponse(data, "Failed to load connected devices"));
      }
      setMachines(Array.isArray(data.machines) ? data.machines : []);
      setError(null);
    } catch (fetchError) {
      if (isDesktop) {
        setMachines([]);
        setError(null);
        return;
      }
      setError(toErrorMessage(fetchError));
    } finally {
      setLoading(false);
    }
  }, [currentToken, isDesktop, serverBase]);

  useEffect(() => {
    if (currentToken) void fetchMachines();
  }, [currentToken, fetchMachines]);

  useEffect(() => {
    if (!currentToken) return undefined;
    const interval = window.setInterval(() => {
      void fetchMachines();
    }, MACHINE_REFRESH_INTERVAL_MS);
    return () => window.clearInterval(interval);
  }, [currentToken, fetchMachines]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      setMachineClock(Date.now());
    }, MACHINE_CLOCK_TICK_MS);
    return () => window.clearInterval(interval);
  }, []);

  const startDesktopConnector = useCallback(async () => {
    if (!isDesktop || !currentToken || !serverBase) return;
    setDesktopConnectorState("starting");
    setDesktopConnectorError(null);
    const result = await startDesktopLocalConnectorFromSession({
      serverUrl: serverBase,
      authToken: currentToken,
    });
    if (result.ok) {
      setDesktopConnectorState(result.status === "started" ? "started" : "skipped");
      setDesktopConnectorError(null);
      setTimeout(() => void fetchMachines(), 1200);
      return;
    }
    setDesktopConnectorState("error");
    setDesktopConnectorError(result.error || "Failed to start desktop connector");
  }, [currentToken, fetchMachines, isDesktop, serverBase]);

  useEffect(() => {
    if (!isDesktop || !currentToken || !serverBase || desktopConnectorState !== "idle") return;
    void startDesktopConnector();
  }, [currentToken, desktopConnectorState, isDesktop, serverBase, startDesktopConnector]);

  const sortedMachines = useMemo(
    () =>
      machines
        .map((machine) => ({
          ...projectMachineSummary(machine, machineClock),
          resolvedKind: inferMachineNodeKind(machine),
        }))
        .sort((a, b) => b.lastSeenAt - a.lastSeenAt),
    [machineClock, machines]
  );

  const kindCounts = useMemo(() => {
    const counts: Record<NodeFilter, number> = {
      all: sortedMachines.length,
      desktop: 0,
      server: 0,
      sandbox: 0,
    };
    for (const m of sortedMachines) {
      counts[m.resolvedKind] += 1;
    }
    return counts;
  }, [sortedMachines]);

  const filteredMachines = useMemo(
    () =>
      nodeFilter === "all"
        ? sortedMachines
        : sortedMachines.filter((m) => m.resolvedKind === nodeFilter),
    [nodeFilter, sortedMachines]
  );

  const createConnectScript = useCallback(async () => {
    if (!currentToken) {
      setConnectCommandError(t("settings.machines.loginRequired", "请先登录后再生成连接命令。"));
      return;
    }

    setCreatingToken(true);
    setConnectCommandError(null);
    try {
      const response = await fetch(`${serverBase}/api/machines/token`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${currentToken}`,
        },
        body: JSON.stringify({ name: "Nolo daemon" }),
      });
      const data = await response.json().catch(() => ({})) as MachineTokenResponse;
      if (!response.ok || !data.apiKey) {
        throw new Error(errorMessageFromResponse(data, "Failed to create machine token"));
      }
      setMachineApiKey(data.apiKey);
      setCopied(false);
      setConnectCommandError(null);
    } catch (tokenError) {
      setConnectCommandError(toErrorMessage(tokenError));
    } finally {
      setCreatingToken(false);
    }
  }, [currentToken, serverBase, t]);

  const copyConnectScript = useCallback(async () => {
    if (!connectCommand || typeof navigator === "undefined" || !navigator.clipboard) return;
    await navigator.clipboard.writeText(connectCommand);
    setCopied(true);
  }, [connectCommand]);

  const createMobilePair = useCallback(async () => {
    if (!currentToken || !serverBase) return;
    setMobilePairLoading(true);
    setMobilePairError(null);
    setCopiedPairField(null);
    try {
      const response = await fetch(`${serverBase}/api/v1/users/mobile-pair/create`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${currentToken}`,
        },
        body: JSON.stringify({}),
      });
      const data = (await response.json().catch(() => ({}))) as MobilePairCreateResponse;
      if (!response.ok || !data.ok || !data.code || !data.connectUri) {
        throw new Error(errorMessageFromResponse(data, "生成手机配对码失败，请重试"));
      }
      setMobilePairData({
        code: data.code,
        connectUri: data.connectUri,
        serverUrl: data.serverUrl || serverBase,
        expiresAt: data.expiresAt ?? Date.now() + 180_000,
      });
    } catch (pairError) {
      setMobilePairError(toErrorMessage(pairError));
    } finally {
      setMobilePairLoading(false);
    }
  }, [currentToken, serverBase]);

  const openMobilePairModal = useCallback(() => {
    setMobilePairOpen(true);
    void createMobilePair();
  }, [createMobilePair]);

  const copyPairText = useCallback(async (field: "code" | "uri", value: string) => {
    if (!value || typeof navigator === "undefined" || !navigator.clipboard) return;
    await navigator.clipboard.writeText(value);
    setCopiedPairField(field);
  }, []);

  const runMachineSmoke = useCallback(async (machineId: string, cliProvider: SmokeCliProvider) => {
    const key = `${machineId}:${cliProvider}`;
    setSmokeState({
      key,
      status: "running",
      message: t("settings.machines.smokeRunning", "正在测试 {{label}}...", {
        label: SMOKE_PROVIDER_LABEL[cliProvider],
      }),
    });

    try {
      const response = await fetch(`${serverBase}/api/machines/smoke`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${currentToken}`,
        },
        body: JSON.stringify({ machineId, cliProvider }),
      });
      const data = await response.json().catch(() => ({})) as MachineSmokeResponse;
      if (!response.ok || !data.ok) {
        throw new Error(errorMessageFromResponse(data, t("settings.machines.smokeFailed", "测试失败")));
      }
      const content = asTrimmedString(data.content);
      const diagnostics = formatSmokeDiagnostics(data.diagnostics);
      setSmokeState({
        key,
        status: content.includes(SMOKE_MARKER) ? "success" : "error",
        message: content.includes(SMOKE_MARKER)
          ? `${SMOKE_SUCCESS_MESSAGES[cliProvider]}${diagnostics}`
          : `${SMOKE_UNVERIFIED_MESSAGES[cliProvider]} 返回：${content || "(empty)"}`,
      });
    } catch (smokeError) {
      setSmokeState({
        key,
        status: "error",
        message:
          smokeError instanceof Error
            ? smokeError.message
            : t("settings.machines.smokeFailed", "测试失败"),
      });
    }
  }, [currentToken, serverBase, t]);

  const disconnectMachine = useCallback(async (machine: MachineSummary) => {
    const confirmed = typeof window === "undefined"
      ? true
      : window.confirm(t(
          "settings.machines.disconnectConfirm",
          "移除 {{name}}？这会撤销当前连接脚本的密钥。",
          { name: machine.name },
        ));
    if (!confirmed) return;

    setDisconnectingMachineId(machine.machineId);
    try {
      const response = await fetch(`${serverBase}/api/machines/${encodeURIComponent(machine.machineId)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${currentToken}` },
      });
      const data = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) {
        throw new Error(errorMessageFromResponse(data, "Failed to disconnect device"));
      }
      setMachines((current) => current.filter((item) => item.machineId !== machine.machineId));
      setSmokeState((current) =>
        current?.key.startsWith(`${machine.machineId}:`) ? null : current
      );
      setError(null);
    } catch (disconnectError) {
      setError(toErrorMessage(disconnectError));
    } finally {
      setDisconnectingMachineId(null);
    }
  }, [currentToken, serverBase, t]);

  if (!currentToken) {
    return <Navigate to="/login" replace />;
  }

  return (
    <div className="desktop-machines-page">
      <div className="desktop-machines-header">
        <div>
          <h1 className="page-title">{t("settings.machines.title", "设备与算力")}</h1>
          <p className="desktop-machines-subtitle">
            {t(
              "settings.machines.subtitle",
              "统一管理你的 MacBook 桌面端、自有服务器与沙盒节点，并支持手机端扫码秒连。创建 CLI Agent 请直接前往「创建 Agent」页面。"
            )}
          </p>
        </div>
        <div className="desktop-machines-actions">
          <Button
            variant="secondary"
            icon={<LuQrCode aria-hidden="true" />}
            onClick={openMobilePairModal}
          >
            {t("settings.machines.connectMobile", "扫码连手机")}
          </Button>
          <Button
            variant="primary"
            icon={<LuPlus aria-hidden="true" />}
            onClick={() => setAddNodeModalOpen(true)}
          >
            {t("settings.machines.addNode", "添加节点")}
          </Button>
          <Button
            variant="secondary"
            icon={<LuRefreshCw aria-hidden="true" />}
            loading={loading}
            onClick={() => void fetchMachines()}
          >
            {t("common.refresh", "刷新")}
          </Button>
        </div>
      </div>

      {error ? (
        <div className="desktop-machine-alert desktop-machine-alert--error">
          {error}
        </div>
      ) : null}

      {desktopConnectorStatus ? (
        <div className={`desktop-machine-alert desktop-machine-alert--${desktopConnectorStatus.tone}`}>
          {desktopConnectorStatus.icon}
          <div className="desktop-machine-alert__body">
            <strong>{desktopConnectorStatus.title}</strong>
            <p>{desktopConnectorStatus.message}</p>
          </div>
          {desktopConnectorState === "error" ? (
            <Button
              variant="secondary"
              icon={<LuRefreshCw aria-hidden="true" />}
              onClick={() => void startDesktopConnector()}
            >
              {t("common.retry", "重试")}
            </Button>
          ) : null}
        </div>
      ) : null}

      {isDesktop ? <DesktopAutostartSection /> : null}

      <div className="desktop-machine-filter-bar" role="tablist" aria-label="节点类型筛选">
        {(
          [
            { key: "all", label: "全部" },
            { key: "desktop", label: "桌面端" },
            { key: "server", label: "自有服务器" },
            { key: "sandbox", label: "沙盒" },
          ] as Array<{ key: NodeFilter; label: string }>
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={nodeFilter === tab.key}
            className={`desktop-machine-filter-tab ${nodeFilter === tab.key ? "is-active" : ""}`}
            onClick={() => setNodeFilter(tab.key)}
          >
            <span>{tab.label}</span>
            <span className="desktop-machine-filter-count">{kindCounts[tab.key]}</span>
          </button>
        ))}
      </div>

      {!loading && filteredMachines.length === 0 ? (
        <div className="desktop-machine-empty">
          <LuLaptop size={22} aria-hidden="true" />
          <div>
            <strong>
              {nodeFilter === "all"
                ? t("settings.machines.empty.title", "还没有接入的算力节点")
                : `还没有接入的${NODE_KIND_LABEL[nodeFilter]}节点`}
            </strong>
            <p>
              {t(
                "settings.machines.empty.desc",
                "点击右上角「添加节点」绑定 MacBook、自有服务器或沙盒；连接成功后这里会显示在线状态、资源水位和已检出的 CLI。"
              )}
            </p>
          </div>
        </div>
      ) : null}

      <div className="desktop-machine-list">
        {filteredMachines.map((machine) => {
          const tone = statusTone(machine);
          const online = tone === "online";
          const connected = machine.connectorStatus === "connected";
          const availableCapabilities = CLI_CAPABILITIES.filter((capability) =>
            machine.capabilities.includes(capability.key)
          );
          const telemetryText = formatMachineTelemetry(machine.telemetry);
          const diagOpen = expandedDiagMachineId === machine.machineId;

          return (
            <article key={machine.machineId} className={`desktop-machine desktop-machine--${tone}`}>
              <div className="desktop-machine__main">
                <div className="desktop-machine__icon">
                  {renderNodeIcon(machine.resolvedKind)}
                </div>
                <div className="desktop-machine__body">
                  <div className="desktop-machine__title-row">
                    <div className="desktop-machine__title-group">
                      <h2>{machine.name}</h2>
                      <span className={`desktop-machine__kind-pill desktop-machine__kind-pill--${machine.resolvedKind}`}>
                        {NODE_KIND_LABEL[machine.resolvedKind]}
                      </span>
                    </div>
                    <div className="desktop-machine__title-actions">
                      <span className="desktop-machine__badge">
                        {online
                          ? t("settings.machines.connected", "已连接")
                          : tone === "warning"
                            ? t("settings.machines.onlineNoWs", "在线，等待任务通道")
                            : t("settings.machines.offline", "离线")}
                      </span>
                      {connected && availableCapabilities.length > 0 ? (
                        <Button
                          variant="secondary"
                          icon={<LuPlay aria-hidden="true" />}
                          onClick={() =>
                            setExpandedDiagMachineId(diagOpen ? null : machine.machineId)
                          }
                        >
                          {diagOpen ? "收起诊断" : "诊断"}
                        </Button>
                      ) : null}
                      <Button
                        variant="secondary"
                        icon={<LuTrash2 aria-hidden="true" />}
                        loading={disconnectingMachineId === machine.machineId}
                        onClick={() => void disconnectMachine(machine)}
                      >
                        {t("settings.machines.disconnect", "移除")}
                      </Button>
                    </div>
                  </div>
                  <div className="desktop-machine__meta">
                    <span>{machine.platform}/{machine.arch}</span>
                    <span>{t("settings.machines.lastSeen", "最近")} {formatRelativeSeen(machine.lastSeenAt)}</span>
                    <span>
                      {connected
                        ? t("settings.machines.readyForTasks", "可接收任务")
                        : t("settings.machines.waitingForDaemon", "等待后台连接")}
                    </span>
                    {telemetryText ? <span>{telemetryText}</span> : null}
                  </div>
                </div>
              </div>

              {availableCapabilities.length > 0 ? (
                <div className="desktop-machine__agents">
                  {availableCapabilities.map((capability) => (
                    <span
                      key={capability.key}
                      className="desktop-machine-agent desktop-machine-agent--available desktop-machine-cli-chip"
                    >
                      <LuTerminal size={13} aria-hidden="true" />
                      <span>{capability.label}</span>
                    </span>
                  ))}
                </div>
              ) : connected ? (
                <div className="desktop-machine__hint">
                  {t("settings.machines.noCliHint", "节点已连接，暂未检测到本地 CLI（Codex / Claude / Gemini 等）。安装后重启连接脚本即可自动识别。")}
                </div>
              ) : null}

              {diagOpen && connected && availableCapabilities.length > 0 ? (
                <div className="desktop-machine__diag-panel">
                  <span className="desktop-machine__diag-label">CLI 连通性测试：</span>
                  <div className="desktop-machine__diag-actions">
                    {availableCapabilities.map((capability) => {
                      const smokeKey = `${machine.machineId}:${capability.provider}`;
                      const isRunning =
                        smokeState?.key === smokeKey && smokeState.status === "running";
                      return (
                        <Button
                          key={capability.key}
                          variant="secondary"
                          icon={<LuPlay aria-hidden="true" />}
                          loading={isRunning}
                          onClick={() => void runMachineSmoke(machine.machineId, capability.provider)}
                        >
                          {t("settings.machines.testCli", "测试")} {capability.label}
                        </Button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {smokeState?.key.startsWith(`${machine.machineId}:`) ? (
                <div className={`desktop-machine__smoke-result desktop-machine__smoke-result--${smokeState.status}`}>
                  {smokeState.status === "success" ? <LuCircleCheck aria-hidden="true" /> : <LuCircleX aria-hidden="true" />}
                  <span>{smokeState.message}</span>
                </div>
              ) : null}
            </article>
          );
        })}
      </div>

      {/* Add Node Modal */}
      {addNodeModalOpen ? (
        <div className="desktop-machine-modal-backdrop" onClick={() => setAddNodeModalOpen(false)}>
          <div className="desktop-machine-modal" onClick={(e) => e.stopPropagation()}>
            <div className="desktop-machine-modal__header">
              <div>
                <strong>{t("settings.machines.connectCommand.title", "添加设备或算力节点")}</strong>
                <p>
                  {t(
                    "settings.machines.connectCommand.cliDesc",
                    "选择节点类型与系统，复制命令到目标机器运行。它会按需安装 nolo-cli 并执行 nolo connect。"
                  )}
                </p>
              </div>
              <button
                type="button"
                className="desktop-machine-modal__close"
                aria-label="关闭"
                onClick={() => setAddNodeModalOpen(false)}
              >
                <LuX size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="desktop-machine-platform-tabs" role="tablist" aria-label="节点类型">
              {(["desktop", "server", "sandbox"] as MachineNodeKind[]).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  role="tab"
                  aria-selected={addNodeKind === kind}
                  className={addNodeKind === kind ? "is-active" : ""}
                  onClick={() => setAddNodeKind(kind)}
                >
                  {NODE_KIND_LABEL[kind]}
                </button>
              ))}
            </div>

            <p className="desktop-machine-modal__hint">
              {addNodeKind === "desktop"
                ? "MacBook / 桌面端：直接登录 Nolo Desktop 会自动接入；也可在任意电脑终端运行下方命令接入。"
                : addNodeKind === "server"
                  ? "自有服务器：在你的 Linux VPS 或内网主机运行下方命令，即可上报内存/负载并作为远程执行节点。"
                  : "沙盒节点：支持在宿主机 Docker 环境中运行隔离工作区，接入后可在对话顶部随时切换。"}
            </p>

            <div className="desktop-machine-connect">
              <div className="desktop-machine-connect__actions">
                <div className="desktop-machine-platform-tabs" role="tablist" aria-label={t("settings.machines.connectCommand.platformLabel", "连接命令系统")}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={commandPlatform === "posix"}
                    className={commandPlatform === "posix" ? "is-active" : ""}
                    onClick={() => {
                      setCommandPlatform("posix");
                      setCopied(false);
                    }}
                  >
                    Mac / Linux
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={commandPlatform === "windows"}
                    className={commandPlatform === "windows" ? "is-active" : ""}
                    onClick={() => {
                      setCommandPlatform("windows");
                      setCopied(false);
                    }}
                  >
                    Windows
                  </button>
                </div>
                <Button
                  variant="secondary"
                  icon={<LuCopy aria-hidden="true" />}
                  disabled={!connectCommand}
                  onClick={() => void copyConnectScript()}
                >
                  {copied ? t("common.copied", "已复制") : t("common.copy", "复制")}
                </Button>
                <Button
                  variant="primary"
                  loading={creatingToken}
                  onClick={() => void createConnectScript()}
                >
                  {machineApiKey
                    ? t("settings.machines.rotateCommand", "重新生成密钥")
                    : t("settings.machines.generateCommand", "生成密钥")}
                </Button>
              </div>
              {connectCommandError ? (
                <div className="desktop-machine-command-error">
                  {connectCommandError}
                </div>
              ) : null}
              <pre>{connectCommand || t("settings.machines.commandEmpty", "点击「生成密钥」后即可复制一键连接命令。")}</pre>
            </div>
          </div>
        </div>
      ) : null}

      {/* Mobile Pair QR Modal */}
      {mobilePairOpen ? (
        <div className="desktop-machine-modal-backdrop" onClick={() => setMobilePairOpen(false)}>
          <div className="desktop-machine-modal desktop-machine-modal--qr" onClick={(e) => e.stopPropagation()}>
            <div className="desktop-machine-modal__header">
              <div>
                <strong>扫码连接 Nolo 手机端</strong>
                <p>用手机系统相机扫描二维码即可直接拉起 Nolo App 自动切服并登录（3 分钟内一次性有效）。</p>
              </div>
              <button
                type="button"
                className="desktop-machine-modal__close"
                aria-label="关闭"
                onClick={() => setMobilePairOpen(false)}
              >
                <LuX size={18} aria-hidden="true" />
              </button>
            </div>

            {mobilePairError ? (
              <div className="desktop-machine-alert desktop-machine-alert--error">
                {mobilePairError}
              </div>
            ) : null}

            <div className="desktop-machine-qr-body">
              {mobilePairLoading ? (
                <div className="desktop-machine-qr-loading">正在生成一次性配对二维码…</div>
              ) : mobilePairData && qrSvg ? (
                <>
                  <div className="desktop-machine-qr-frame">
                    <svg
                      viewBox={`0 0 ${qrSvg.viewBoxSize} ${qrSvg.viewBoxSize}`}
                      width="196"
                      height="196"
                      role="img"
                      aria-label="Nolo 手机端快速连接二维码"
                    >
                      <rect width={qrSvg.viewBoxSize} height={qrSvg.viewBoxSize} fill="#ffffff" />
                      <path d={qrSvg.path} fill="#0f172a" />
                    </svg>
                  </div>
                  <div className="desktop-machine-qr-code-row">
                    <span>连接码：</span>
                    <code>{mobilePairData.code}</code>
                    <Button
                      variant="secondary"
                      icon={<LuCopy aria-hidden="true" />}
                      onClick={() => void copyPairText("code", mobilePairData.code)}
                    >
                      {copiedPairField === "code" ? "已复制" : "复制"}
                    </Button>
                  </div>
                  <div className="desktop-machine-qr-footer">
                    <span>目标服务器：{mobilePairData.serverUrl}</span>
                    {/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(mobilePairData.serverUrl) ? (
                      <span className="desktop-machine-command-error">
                        当前为本机回环地址，手机扫码连接需使用局域网 IP 或公网域名。
                      </span>
                    ) : null}
                    <div className="desktop-machine-qr-footer-actions">
                      <Button
                        variant="secondary"
                        icon={<LuCopy aria-hidden="true" />}
                        onClick={() => void copyPairText("uri", mobilePairData.connectUri)}
                      >
                        {copiedPairField === "uri" ? "已复制链接" : "复制连接链接"}
                      </Button>
                      <Button
                        variant="secondary"
                        icon={<LuRefreshCw aria-hidden="true" />}
                        loading={mobilePairLoading}
                        onClick={() => void createMobilePair()}
                      >
                        刷新二维码
                      </Button>
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};

export default DesktopMachines;
