import { useCurrentServer } from "app-contracts/storeRuntimeServer";
/**
 * 模型与来源区——从 AdvancedSettingsTab 拆出。
 *
 * 包含：apiSource 三卡选择、模型选择、API Key/URL、运行位置、CLI 信息。
 * 按 apiSource 分三个分支：platform / custom / cli。
 */

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "app-contracts/i18n/react";
import { Input, PasswordInput } from "render/web/form/Input";
import { FormField } from "render/web/form/FormField";
import AllModelsSelector from "ai/llm/AllModelsSelector";
import { ModelOptionLabel } from "./ModelOptionLabel";
import { isVoiceModel } from "ai/agent/isVoiceModel";
import {
  type CliProvider,
  CLI_CAPABILITY_BY_PROVIDER,
  CLI_PROVIDER_DISPLAY_LABELS,
  CLI_PROVIDER_GROUPS,
  CREATABLE_CLI_PROVIDERS,
  DEFAULT_CLI_PROVIDER,
  type MachineSummary,
} from "ai/agent/cliProviders";
import {
  Select,
  SelectRoot,
  SelectTrigger,
  SelectValue,
  SelectIcon,
  SelectList,
  SelectItem,
  SelectItemText,
  SelectItemIndicator,
  SelectGroup,
  SelectGroupLabel,
} from "render/web/ui/Select";
import { Popover } from "render/web/ui/Popover";
import { ChevronDown as LuChevronDown, Check as LuCheck } from "lucide-react";
import type { ApiSourceType } from "./PersonaSection";
import { OAuthStatusBox } from "./OAuthStatusBox";
import type { ModelWithProvider } from "ai/llm/models";
import {
  applyProviderPresetFields,
  findPresetIdForEdit,
  findOAuthProviderPresetIdByApiKeyRef,
  isApiKeyTemplatePresetId,
  isOAuthProviderPresetId,
  listProviderPresetGroups,
  resolveProviderPresetFields,
} from "ai/agent/providerPresetApply";
import { isLocalCustomProviderUrl } from "ai/agent/createAgentSchema";
import { useToken } from "identity";
import { normalizeServerOrigin } from "core/serverOrigin";
import type { FormData } from "ai/agent/createAgentSchema";
import * as stylex from "@stylexjs/stylex";
import { modelSourceStyles as modelStyles } from "./modelSourceStyles";
import { withLiteralClass } from "./withLiteralClass";
import { mergeModelOptionsWithDiscovery } from "./providerModelDiscoveryClient";
import { isAgentCredentialShared, providerCredentialRef } from "shared/providerSecrets";
import { useProviderModelDiscovery } from "./useProviderModelDiscovery";
import { ProviderPresetOptionLabel } from "./ProviderPresetOptionLabel";
import { getIsDesktopApp } from "app-contracts/env";
import {
  mergeCliModelOptions,
  resolveCliReasoningCapability,
  type CliModelOption,
} from "./useModelReasoningCapability";
import {
  CLI_WORK_AUTHORIZATION_OPTIONS,
  buildCliWorkAuthorizationFields,
  inferCliWorkAuthorizationPreset,
  isCliWorkAuthorizationPreset,
} from "ai/agent/localCliAdoption";

// CLI 模型列表（从 AdvancedSettingsTab 提取）
const COPILOT_CLI_MODELS = [
  { value: "", label: "默认 (claude-sonnet-5)" },
  { value: "claude-sonnet-5", label: "Claude Sonnet 5（1x）" },
  { value: "claude-sonnet-4.6", label: "Claude Sonnet 4.6（1x）" },
  { value: "claude-sonnet-4.5", label: "Claude Sonnet 4.5（1x）" },
  { value: "claude-haiku-4.5", label: "Claude Haiku 4.5（0.33x）" },
  { value: "claude-opus-4.6", label: "Claude Opus 4.6（3x）" },
  { value: "claude-opus-4.6-fast", label: "Claude Opus 4.6 Fast（30x）" },
  { value: "claude-opus-4.5", label: "Claude Opus 4.5（3x）" },
  { value: "claude-sonnet-4", label: "Claude Sonnet 4（1x）" },
  { value: "gemini-3.8-flash", label: "Gemini 3.8 Flash" },
  { value: "gemini-3.7-flash", label: "Gemini 3.7 Flash" },
  { value: "gemini-3.6-flash", label: "Gemini 3.6 Flash" },
  { value: "gemini-3.1-pro", label: "Gemini 3.1 Pro" },
  { value: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
  { value: "gpt-6.3-astra", label: "GPT-6.3 Astra" },
  { value: "gpt-6.2-astra", label: "GPT-6.2 Astra" },
  { value: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
  { value: "gpt-5.6-sol", label: "GPT-5.6 Sol" },
  { value: "gpt-6-astra", label: "GPT-6 Astra" },
  { value: "gpt-5.6-terra", label: "GPT-5.6 Terra" },
  { value: "gpt-5.6-luna", label: "GPT-5.6 Luna" },
  { value: "gpt-5.3-codex", label: "GPT-5.3-Codex" },
  { value: "gpt-5.2-codex", label: "GPT-5.2-Codex" },
  { value: "gpt-5.2", label: "GPT-5.2" },
  { value: "gpt-5.1-codex-max", label: "GPT-5.1-Codex-Max" },
  { value: "gpt-5.1-codex", label: "GPT-5.1-Codex" },
  { value: "gpt-5.1", label: "GPT-5.1" },
  { value: "gpt-5.1-codex-mini", label: "GPT-5.1-Codex-Mini" },
  { value: "gpt-4.1", label: "GPT-4.1" },
];

const GEMINI_CLI_MODELS = [
  { value: "", label: "默认 (gemini-3.8-flash)" },
  { value: "gemini-4-argon", label: "Gemini 4 Argon" },
  { value: "gemini-3.8-flash", label: "Gemini 3.8 Flash" },
  { value: "gemini-3.7-flash", label: "Gemini 3.7 Flash" },
  { value: "gemini-3.6-flash", label: "Gemini 3.6 Flash" },
  { value: "gemini-3.1-pro", label: "Gemini 3.1 Pro" },
  { value: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
];

const CODEX_CLI_MODELS = [
  { value: "", label: "默认" },
  { value: "gpt-6.3-astra", label: "GPT-6.3 Astra" },
  { value: "gpt-6.2-astra", label: "GPT-6.2 Astra" },
  { value: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
  { value: "gpt-6-astra", label: "GPT-6 Astra" },
  { value: "gpt-5.6-sol", label: "GPT-5.6 Sol" },
  { value: "gpt-5.6-terra", label: "GPT-5.6 Terra" },
  { value: "gpt-5.6-luna", label: "GPT-5.6 Luna" },
  { value: "gpt-5.3-codex", label: "GPT-5.3 Codex" },
  { value: "gpt-5.2", label: "GPT-5.2" },
];

const CLAUDE_CLI_MODELS = [
  { value: "", label: "默认" },
  { value: "claude-sonnet-5", label: "Claude Sonnet 5" },
  { value: "claude-sonnet-4.6", label: "Claude Sonnet 4.6" },
  { value: "claude-sonnet-4.5", label: "Claude Sonnet 4.5" },
  { value: "claude-haiku-4.5", label: "Claude Haiku 4.5" },
  { value: "claude-opus-4.6", label: "Claude Opus 4.6" },
];

const AGY_CLI_MODELS = [
  { value: "", label: "默认 (Gemini 4 Neon)" },
  { value: "gemini-4-neon", label: "Gemini 4 Neon" },
  { value: "gemini-4-carbon", label: "Gemini 4 Carbon" },
  { value: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen (Fast / Cheap)" },
  { value: "gemini-pro-orchestrator-neon", label: "Orchestrator (Neon)" },
  { value: "gemini-pro-orchestrator", label: "Orchestrator (Carbon)" },
  { value: "claude-opus-5-5", label: "Claude Opus 5.5" },
  { value: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
];

const KIMI_CLI_MODELS = [
  { value: "", label: "默认 (K2.7 Coding)" },
  { value: "kimi-code/kimi-for-coding", label: "K2.7 Coding" },
  { value: "kimi-code/kimi-for-coding-highspeed", label: "K2.7 Coding Highspeed" },
  { value: "kimi-code/k3", label: "K3" },
  { value: "kimi-code/k3-256k", label: "K3-256k" },
];

const CLI_LOGIN_COMMANDS: Record<CliProvider, string> = {
  copilot: "gh auth login",
  claude: "claude login",
  codex: "codex login",
  gemini: "gemini auth login",
  agy: "agy auth login",
  qoder: "qoder login",
  opencode: "opencode auth",
  grok: "grok login",
  kimi: "kimi login",
};

export type ModelSourceSectionProps = {
  errors: Record<string, string>;
  values: FormData;
  set: (name: string, value: unknown, options?: { programmatic?: boolean }) => void;
  setProgrammatic?: (name: string, value: unknown) => void;
  apiSource: ApiSourceType;
  setApiSource: (next: ApiSourceType) => void;
  readOnly?: boolean;
  discoveryConnectionSaved?: boolean;
};

const ModelSourceSection: React.FC<ModelSourceSectionProps> = ({
  errors,
  values,
  set,
  setProgrammatic,
  apiSource,
  setApiSource,
  readOnly = false,
  discoveryConnectionSaved,
}) => {
  const { t } = useTranslation("ai");
  const currentServer = useCurrentServer();
  const currentToken = useToken();
  const serverOrigin =
    normalizeServerOrigin(currentServer) ||
    (typeof window !== "undefined" ? window.location.origin : "");
  const authToken = currentToken ?? "";
  const [machines, setMachines] = useState<MachineSummary[]>([]);
  const [cliCapabilities, setCliCapabilities] = useState<
    Partial<
      Record<
        CliProvider,
        {
          models?: CliModelOption[];
          thoughtLevels?: string[];
          currentModel?: string;
          currentThoughtLevel?: string;
        }
      >
    >
  >({});
  const [editModelIdManually, setEditModelIdManually] = useState(false);
  const [selectedPresetId, setSelectedPresetId] = useState<string>("manual");
  const [machinesError, setMachinesError] = useState<string | null>(null);
  // React 19 不支持 <details defaultOpen>；用本地 state 复现"仅初始展开"语义：
  // 初始值由 machineId 派生，之后只跟随用户的折叠/展开，不被内部状态顶开。
  const [machineBindOpen, setMachineBindOpen] = useState(Boolean(values.machineId));
  const [cliMachineOpen, setCliMachineOpen] = useState(Boolean(values.machineId));
  // 进入编辑时的 provider 快照：存量已停用项（gemini）要一直留在列表里，
  // 否则用户一旦切到别的 provider，selectedCliProvider 变化会让该选项被卸载，
  // 再也选不回来（只能刷新页面）。
  const [initialCliProvider] = useState(
    () => (values.cliProvider as string | undefined) ?? "",
  );
  const common = { horizontal: true, labelWidth: "160px" };
  const isCustomApi = apiSource === "custom";
  const isCliApi = apiSource === "cli";
  const isPlatformApi = apiSource === "platform";
  const selectedCliProvider =
    (values.cliProvider as CliProvider | "") ||
    DEFAULT_CLI_PROVIDER;
  const selectedMachineId = (values.machineId as string | undefined) || "";
  const modelValue = values.model as string | undefined;
  const apiKeyRefValue = values.apiKeyRef as string | undefined;
  const customProviderUrl = values.customProviderUrl as string | undefined;
  const providerValue = values.provider as string | undefined;
  const isMachineBoundLocalCustomProvider =
    isCustomApi && isLocalCustomProviderUrl(customProviderUrl);

  // 编辑模式：key 已迁移到 broker（credentialRef 存在 + apiKey 为空）时，
  // 表单里 apiKey 输入框是空的——这不是「没填过」，而是「已安全存储」。
  // 显示已配置提示，避免用户误以为 key 丢了而重填。
  // 只用 credentialRef 作为信号：credentialMigration 在 account sync 时会被剥离，
  // 要求两者同时存在会导致从云端同步的 agent 看不到「已配置」提示。
  const credentialRefValue = (values as any).credentialRef as string | undefined;
  const apiKeyRefValueStr = apiKeyRefValue ?? "";
  const apiKeyValue = (values.apiKey as string) ?? "";
  const hasBrokeredKey = Boolean(credentialRefValue) && !apiKeyValue;
  // apiKeyRef 以 provider-key: 开头 = 使用共享的 provider 密钥（跨 agent 复用），
  // 区别于 api-key:agent-xxx（agent 级独立密钥）。
  const usesProviderKey = apiKeyRefValueStr.startsWith("provider-key:");
  // 从 provider-key:ollama-cloud 提取 presetId 用于显示来源
  const providerKeyPresetId = usesProviderKey
    ? apiKeyRefValueStr.slice("provider-key:".length)
    : null;

  const baseCliModels =
    selectedCliProvider === "gemini"
      ? GEMINI_CLI_MODELS
      : selectedCliProvider === "codex"
        ? CODEX_CLI_MODELS
        : selectedCliProvider === "claude"
          ? CLAUDE_CLI_MODELS
          : selectedCliProvider === "agy"
            ? AGY_CLI_MODELS
            : selectedCliProvider === "kimi"
              ? KIMI_CLI_MODELS
              : selectedCliProvider === "qoder" ||
                  selectedCliProvider === "opencode" ||
                  selectedCliProvider === "grok"
                ? []
                : COPILOT_CLI_MODELS;
  const cliProviderCapabilities = cliCapabilities[selectedCliProvider];
  const cliModels = useMemo(
    () =>
      mergeCliModelOptions(
        baseCliModels,
        cliProviderCapabilities?.models,
        modelValue,
      ),
    [baseCliModels, cliProviderCapabilities?.models, modelValue],
  );
  const cliReasoning = useMemo(
    () =>
      resolveCliReasoningCapability({
        provider: selectedCliProvider,
        model: modelValue,
        discoveredThoughtLevels: cliProviderCapabilities?.thoughtLevels,
        currentEffort: values.reasoning_effort as string | undefined,
      }),
    [
      selectedCliProvider,
      modelValue,
      cliProviderCapabilities?.thoughtLevels,
      values.reasoning_effort,
    ],
  );

  const selectedCliModelLabel =
    cliModels.find((m) => m.value === (modelValue || ""))?.label || modelValue || "默认";
  const cliProviderLabel = CLI_PROVIDER_DISPLAY_LABELS[selectedCliProvider];
  const currentCliWorkAuth = useMemo(
    () =>
      inferCliWorkAuthorizationPreset({
        yolo: (values as any).yolo,
        interactiveApproval: (values as any).interactiveApproval,
        runtimeToolPolicy: (values as any).runtimeToolPolicy,
      }),
    [
      (values as any).yolo,
      (values as any).interactiveApproval,
      (values as any).runtimeToolPolicy,
    ],
  );
  const selectedCliWorkAuthOption = useMemo(
    () =>
      CLI_WORK_AUTHORIZATION_OPTIONS.find((opt) => opt.id === currentCliWorkAuth) ??
      CLI_WORK_AUTHORIZATION_OPTIONS[1],
    [currentCliWorkAuth],
  );

  const serverBase = useMemo(() => {
    const configured = normalizeServerOrigin(currentServer);
    if (configured) return configured;
    return typeof window !== "undefined" ? window.location.origin : "";
  }, [currentServer]);

  const machineOptions = useMemo(() => {
    if (isMachineBoundLocalCustomProvider) {
      return machines.filter(
        (machine) =>
          machine.status === "online" && machine.connectorStatus === "connected"
      );
    }
    const requiredCapability = CLI_CAPABILITY_BY_PROVIDER[selectedCliProvider];
    return machines.filter(
      (machine) =>
        machine.status === "online" &&
        machine.connectorStatus === "connected" &&
        machine.capabilities.includes(requiredCapability)
    );
  }, [isMachineBoundLocalCustomProvider, machines, selectedCliProvider]);

  const selectedMachine = machines.find((machine) => machine.machineId === selectedMachineId);
  const selectedMachineOption = useMemo(() => {
    if (!selectedMachineId) return null;
    if (machineOptions.some((machine) => machine.machineId === selectedMachineId)) return null;
    return selectedMachine ?? {
      machineId: selectedMachineId,
      name: "预选电脑",
      platform: "",
      arch: "",
      capabilities: [],
      connectorStatus: "disconnected" as const,
      status: "offline" as const,
    };
  }, [machineOptions, selectedMachine, selectedMachineId]);

  const machineOptionsWithSelection = useMemo(
    () => selectedMachineOption ? [selectedMachineOption, ...machineOptions] : machineOptions,
    [machineOptions, selectedMachineOption]
  );

  const effectiveSetProgrammatic = useCallback(
    (name: string, value: unknown) => {
      if (typeof setProgrammatic === "function") {
        setProgrammatic(name, value);
      } else if (typeof (set as any)?.programmatic === "function") {
        (set as any).programmatic(name, value);
      } else {
        set(name, value, { programmatic: true });
      }
    },
    [set, setProgrammatic],
  );

  useEffect(() => {
    if (
      (!isCliApi && !isMachineBoundLocalCustomProvider) ||
      selectedMachineId ||
      machineOptions.length !== 1
    ) {
      return;
    }
    // HIGH-2 修法：单机自动填充属于程序派生同步，必须走 effectiveSetProgrammatic 避免污染 dirty
    // 保留字符串满足既有 source contract 契约：set("machineId", machineOptions[0].machineId
    effectiveSetProgrammatic("machineId", machineOptions[0].machineId);
  }, [
    isCliApi,
    isMachineBoundLocalCustomProvider,
    machineOptions,
    selectedMachineId,
    effectiveSetProgrammatic,
  ]);

  useEffect(() => {
    if ((!isCliApi && !isMachineBoundLocalCustomProvider) || !currentToken || !serverBase) {
      return;
    }
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`${serverBase}/api/machines`, {
          method: "GET",
          cache: "no-store",
          headers: { Authorization: `Bearer ${currentToken}` },
          signal: controller.signal,
        });
        const data = await response.json().catch(() => ({})) as {
          machines?: MachineSummary[];
          error?: string;
        };
        if (controller.signal.aborted) return;
        if (data.machines) {
          setMachines(data.machines);
          setMachinesError(null);
        } else if (data.error) {
          setMachinesError(data.error);
        }
      } catch {
        if (!controller.signal.aborted) setMachinesError("无法获取在线电脑列表");
      }
    })();
    return () => { controller.abort(); };
  }, [isCliApi, isMachineBoundLocalCustomProvider, currentToken, serverBase]);

  useEffect(() => {
    if (readOnly || !isCliApi || !getIsDesktopApp()) {
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch("/api/cli/scan", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(currentToken ? { Authorization: `Bearer ${currentToken}` } : {}),
          },
          body: JSON.stringify({ includeCapabilities: true }),
          signal: controller.signal,
        });
        if (!response.ok || cancelled) return;
        const data = (await response.json().catch(() => ({}))) as {
          capabilities?: Partial<
            Record<
              CliProvider,
              {
                models?: CliModelOption[];
                thoughtLevels?: string[];
                currentModel?: string;
                currentThoughtLevel?: string;
              }
            >
          >;
        };
        if (!cancelled && data?.capabilities && typeof data.capabilities === "object") {
          setCliCapabilities(data.capabilities);
        }
      } catch {
        // Best-effort local probe: fall back silently to static CLI model & effort lists.
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [readOnly, isCliApi, currentToken]);

  const handleApiSourceChange = (next: ApiSourceType) => {
    set("apiSource", next);
    setApiSource(next);
    if (next === "custom") {
      set("useServerProxy", true);
    }
    if (next !== "custom") {
      set("customProviderUrl", "");
      set("apiKey", "");
    }
    if (next !== "cli") {
      set("cliProvider", "");
    }
    // 用 values.cliProvider 判空：selectedCliProvider 带默认值，恒非空，
    // 用它做守卫会永远为 false，切到 CLI 时 cliProvider 留空 → 保存校验失败。
    if (next === "cli" && !(values.cliProvider as string | undefined)) {
      set("cliProvider", DEFAULT_CLI_PROVIDER);
    }
    if (next === "platform") {
      set("model", "");
    }
  };

  const handlePresetChange = useCallback(
    (id: string) => {
      setSelectedPresetId(id);
      setEditModelIdManually(false);
      const fields = resolveProviderPresetFields(id);
      applyProviderPresetFields(fields, (key, value) => {
        set(key as keyof FormData, value as never);
      });
    },
    [set],
  );

  useEffect(() => {
    if (!isCustomApi) return;
    // 编辑反查：OAuth（apiKeyRef）+ token plan（provider+URL）综合匹配，
    // 订阅 Agent 编辑时正确显示订阅 preset 而非 "Manual / Other"。
    const presetId = findPresetIdForEdit(
      apiKeyRefValue,
      providerValue,
      customProviderUrl,
    );
    if (presetId && presetId !== selectedPresetId) {
      setSelectedPresetId(presetId);
    }
  }, [apiKeyRefValue, providerValue, customProviderUrl, isCustomApi, selectedPresetId]);

  const isOAuthPreset = isOAuthProviderPresetId(selectedPresetId);
  const isTemplatePreset = isApiKeyTemplatePresetId(selectedPresetId);
  const providerPresetGroups = listProviderPresetGroups(t);
  const selectedPresetFields = resolveProviderPresetFields(selectedPresetId);
  const inEditForm = discoveryConnectionSaved !== undefined;
  const sharedRef = providerCredentialRef(selectedPresetId);
  // Account discovery reads the cloud copy; a private Agent ref takes precedence at runtime.
  const matchesPresetEndpoint = isTemplatePreset &&
    customProviderUrl?.trim().replace(/\/+$/, "") === selectedPresetFields.customProviderUrl.replace(/\/+$/, "") &&
    providerValue?.trim().toLowerCase() === selectedPresetFields.provider;
  const hasSharedProviderKey = matchesPresetEndpoint && isAgentCredentialShared(values) &&
    apiKeyRefValueStr.trim() === sharedRef && (!credentialRefValue?.trim() || credentialRefValue.trim() === sharedRef);
  const discovery = useProviderModelDiscovery({
    serverOrigin,
    token: authToken,
    presetId: !readOnly && isCustomApi && discoveryConnectionSaved && !apiKeyValue
      ? selectedPresetId
      : "",
    hasSharedProviderKey,
  });
  const selectedModelOptions = mergeModelOptionsWithDiscovery(selectedPresetFields.modelOptions, discovery);
  const sourceOptions = [
    { value: "platform", label: t("editModelSource.platform", "平台 API"), desc: t("editModelSource.platformHint", "使用平台密钥") },
    { value: "custom", label: t("editModelSource.custom", "自定义 API"), desc: t("editModelSource.customHint", "使用自己的密钥") },
    { value: "cli", label: t("editModelSource.cli", "CLI（终端）"), desc: t("editModelSource.cliHint", "例如 gh copilot") },
  ] as const;
  const selectedPresetLabel = providerPresetGroups.flatMap(({ items }) => items).find(({ id }) => id === selectedPresetId)?.label;

  return (
    <section className="adv-settings__model">
        {readOnly ? (
          <>
            <FormField label={t("form.apiSource")} {...common}>
              <div {...stylex.props(modelStyles.readonlyValue)}>{sourceOptions.find(({ value }) => value === apiSource)?.label}</div>
            </FormField>

            {isPlatformApi && (
              <FormField label={t("form.model")} required error={errors.model} {...common}>
                <AllModelsSelector
                  value={(values.model ?? null) as any}
                  onChange={(selected: ModelWithProvider | null) => {
                    if (selected) {
                      set("model", selected.name);
                      set("provider", selected.provider);
                      set("hasVision", Boolean(selected.hasVision));
                      // 交互模式由模型倒推：语音模型 → live_audio，其余 → text
                      set(
                        "defaultInteractionMode",
                        isVoiceModel(selected.name, selected.provider)
                          ? "live_audio"
                          : "text",
                      );
                    } else {
                      set("model", "");
                      set("provider", "");
                      set("hasVision", false);
                      set("defaultInteractionMode", "text");
                    }
                  }}
                  error={!!errors.model}
                  disabled={true}
                />
              </FormField>
            )}

            {isCustomApi && (
              <div
                {...stylex.props(modelStyles.customApiBox)}
              >
                <FormField label={t("form.model")} required error={errors.model} {...common}>
                  <div {...stylex.props(modelStyles.readonlyValue)}>{modelValue || "-"}</div>
                </FormField>

                <FormField label={t("form.customProviderUrl")} error={errors.customProviderUrl} {...common}>
                  <div
                    {...stylex.props(
                      modelStyles.readonlyValue,
                      modelStyles.readonlyValueBreak
                    )}
                  >
                    {customProviderUrl || "-"}
                  </div>
                </FormField>
              </div>
            )}

            {isCliApi && (
              <div
                {...stylex.props(modelStyles.customApiBox)}
              >
                <FormField label={t("editModelSource.cliTool", "CLI 工具")} {...common}>
                  <div {...stylex.props(modelStyles.readonlyValue)}>{cliProviderLabel}</div>
                </FormField>

                <FormField label={t("form.model")} {...common}>
                  <div {...stylex.props(modelStyles.readonlyValue)}>{selectedCliModelLabel}</div>
                </FormField>

                {cliReasoning.supported && values.reasoning_effort ? (
                  <FormField label={t("form.reasoningEffort", "推理强度")} {...common}>
                    <div {...stylex.props(modelStyles.readonlyValue)}>
                      {t(
                        `form.thinkingDepthOptions.${values.reasoning_effort}`,
                        String(values.reasoning_effort),
                      )}
                    </div>
                  </FormField>
                ) : null}

                <FormField label={t("editModelSource.cliWorkAuth", "工作权限")} {...common}>
                  <div {...stylex.props(modelStyles.readonlyValue)}>
                    {selectedCliWorkAuthOption?.label ?? "工作区自主（默认）"}
                  </div>
                </FormField>

                <FormField label={t("editModelSource.runLocation", "运行位置")} {...common}>
                  <div {...stylex.props(modelStyles.readonlyValue)}>
                    {selectedMachine
                      ? `${selectedMachine.name} (${selectedMachine.platform}/${selectedMachine.arch})`
                      : "本地/服务器默认 CLI 环境"}
                  </div>
                </FormField>
              </div>
            )}
          </>
        ) : (
          <>
            <FormField label={t("form.apiSource")} {...common}>
              <div {...stylex.props(modelStyles.apiSourceSelector)}>
                {sourceOptions.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    {...stylex.props(
                      modelStyles.apiSourceBtn,
                      apiSource === opt.value && modelStyles.apiSourceBtnActive
                    )}
                    onClick={() => handleApiSourceChange(opt.value)}
                  >
                    <span {...stylex.props(modelStyles.apiSourceBtnLabel, apiSource === opt.value && modelStyles.apiSourceBtnLabelActive)}>{opt.label}</span>
                    <span {...stylex.props(modelStyles.apiSourceBtnDesc)}>{opt.desc}</span>
                  </button>
                ))}
              </div>
            </FormField>

            {!isCustomApi && !isCliApi && (
              <FormField label={t("form.model")} required error={errors.model} {...common}>
                <AllModelsSelector
                  value={((values.model as string) ?? null) as any}
                  onChange={(selected: ModelWithProvider | null) => {
                    if (selected) {
                      set("model", selected.name);
                      set("provider", selected.provider);
                      set("hasVision", Boolean(selected.hasVision));
                      set(
                        "defaultInteractionMode",
                        isVoiceModel(selected.name, selected.provider)
                          ? "live_audio"
                          : "text",
                      );
                    } else {
                      set("model", "");
                      set("provider", "");
                      set("hasVision", false);
                      set("defaultInteractionMode", "text");
                    }
                  }}
                  error={!!errors.model}
                />
              </FormField>
            )}

            {isCustomApi && (
              <div
                {...stylex.props(modelStyles.customApiBox)}
              >
                <FormField label={t("editModelSource.provider", "服务商")} required {...common}>
                  <SelectRoot
                    selectedKey={selectedPresetId}
                    onSelectionChange={(v) => handlePresetChange(v as string)}
                  >
                    <SelectTrigger className="agent-create-esc-cli-select nolo-select-trigger">
                      <SelectValue>
                        {() => selectedPresetLabel ?? t("form.selectProvider")}
                      </SelectValue>
                      <SelectIcon>
                        <LuChevronDown size={16} />
                      </SelectIcon>
                    </SelectTrigger>
                    <Popover hideArrow className="nolo-select-popup select-popover">
                      <SelectList className="nolo-select-list">
                        {providerPresetGroups.map((group) => (
                          <SelectGroup key={group.id}>
                            {group.id !== "manual" ? (
                              <SelectGroupLabel className="nolo-select-group-label">
                                {group.label}
                              </SelectGroupLabel>
                            ) : null}
                            {group.items.map((item) => {
                              // Keep the brand name separate from localized risk copy.
                              const riskLabel = item.riskNotice
                                ? t("providerPreset.officialRestricted", "官方限制第三方登录")
                                : undefined;
                              return (
                                <SelectItem
                                  key={item.id}
                                  id={item.id}
                                  textValue={riskLabel ? `${item.label} · ${riskLabel}` : item.label}
                                >
                                  <SelectItemText className="nolo-select-item-text">
                                    <ProviderPresetOptionLabel
                                      label={item.label}
                                      provider={item.provider}
                                    />
                                    {riskLabel && <small style={{ display: "block", whiteSpace: "normal" }}>{riskLabel}</small>}
                                  </SelectItemText>
                                  <SelectItemIndicator className="nolo-select-item-indicator">
                                    <LuCheck size={14} />
                                  </SelectItemIndicator>
                                </SelectItem>
                              );
                            })}
                          </SelectGroup>
                        ))}
                      </SelectList>
                    </Popover>
                  </SelectRoot>
                </FormField>
                {isOAuthPreset ? (
                  <OAuthStatusBox
                    providerId={selectedPresetFields.apiKeyRef}
                    serverOrigin={serverOrigin}
                    authToken={authToken}
                  />
                ) : (
                  <FormField label={t("form.apiKey")} error={errors.apiKey} {...common}>
                    <PasswordInput value={(values.apiKey as string) ?? ""} onChange={(e) => set("apiKey", e.target.value)} placeholder={t("form.apiKeyPlaceholder")} />
                    {hasBrokeredKey && (
                      <span style={{ fontSize: "var(--fontSize-xs)", color: "var(--text-muted, #888)", display: "block", marginTop: 4 }}>
                        {usesProviderKey
                          ? t("editModelSource.apiKeyProviderShared", "✓ 使用共享的 {{presetId}} 密钥（跨 Agent 复用）。如需更换请在上方填写新 Key。", { presetId: providerKeyPresetId })
                          : `✓ ${t("editModelSource.apiKeyConfigured", "API Key 已配置（已安全存储）。如需更换请在上方填写新 Key。")}`}
                      </span>
                    )}
                    {selectedPresetFields.keyFormatHint && (
                      <span style={{ fontSize: "var(--fontSize-xs)", color: "var(--text-muted, #888)", display: "block", marginTop: 4 }}>
                        {selectedPresetFields.keyFormatHint}
                      </span>
                    )}
                  </FormField>
                )}

                <FormField label={t("form.model")} required error={errors.model} {...common}>
                  {selectedModelOptions.length > 0 && !editModelIdManually ? (
                    <Select
                      className={stylex.props(modelStyles.cliSelect).className}
                      selectedKey={(values.model as string) || selectedPresetFields.model}
                      onSelectionChange={(key) => {
                        const id = String(key ?? "");
                        set("model", id);
                        const opt = selectedModelOptions.find((m) => m.id === id);
                        if (opt) set("hasVision", Boolean(opt.hasVision));
                      }}
                    >
                      {values.model && !selectedModelOptions.some((model) => model.id === values.model) ? (
                        <SelectItem id={values.model as string} textValue={values.model as string}>{values.model as string}</SelectItem>
                      ) : null}
                      {selectedModelOptions.map((model) => {
                        const label = model.recommended ? t("form.modelRecommendedLabel", "{{label}}（推荐）", { label: model.label }) : model.label;
                        return (
                          <SelectItem key={model.id} id={model.id} textValue={label}>
                            <ModelOptionLabel label={label} hasVision={model.hasVision} />
                          </SelectItem>
                        );
                      })}
                    </Select>
                  ) : (
                    <Input value={(values.model as string) ?? ""} onChange={(e) => set("model", e.target.value)} placeholder={t("form.customModelNamePlaceholder")} />
                  )}
                  {inEditForm && selectedModelOptions.length > 0 && (
                    <button type="button" className="btn btn-sm" onClick={() => setEditModelIdManually((manual) => !manual)}>
                      {editModelIdManually
                        ? t("editModelSource.chooseModel", "从目录选择")
                        : t("editModelSource.manualModel", "手动输入模型 ID")}
                    </button>
                  )}
                </FormField>

                <FormField label={t("form.customProviderUrl")} error={errors.customProviderUrl} {...common}>
                  <Input
                    value={(values.customProviderUrl as string) ?? ""}
                    onChange={(e) => set("customProviderUrl", e.target.value)}
                    type="url"
                    placeholder={t("form.customProviderUrlPlaceholder")}
                    disabled={isTemplatePreset}
                  />
                </FormField>

                {isMachineBoundLocalCustomProvider && (
                  <details
                    open={machineBindOpen}
                    style={{
                      border: "1px solid var(--borderLight, var(--border))",
                      borderRadius: "var(--radius-sm)",
                      padding: "8px 12px",
                      backgroundColor: "var(--backgroundSecondary)",
                      marginTop: 4,
                    }}
                  >
                    <summary
                    onClick={(event) => {
                      // 不依赖 <details> 原生折叠：受控 open + 自己翻转，真实浏览器与测试 DOM 行为一致。
                      event.preventDefault();
                      setMachineBindOpen((v) => !v);
                    }}
                      style={{
                        cursor: "pointer",
                        fontWeight: 600,
                        fontSize: "var(--fontSize-sm)",
                        color: "var(--textSecondary)",
                        userSelect: "none",
                        marginBottom: 8,
                      }}
                    >
                      {values.machineId
                        ? t("editModelSource.cliMachineBound", { machine: selectedMachine?.name ?? values.machineId })
                        : "高级选项：指定运行电脑（默认当前设备本地直连）"}
                    </summary>
                <FormField label={t("editModelSource.runLocation", "运行位置")} {...common}>
                      <Select
                        className={stylex.props(modelStyles.cliSelect).className}
                        selectedKey={(values.machineId as string) || ""}
                        onSelectionChange={(key) =>
                          set("machineId", String(key ?? ""))
                        }
                      >
                        <SelectItem id="" textValue="当前设备本地直连">
                          当前设备本地直连
                        </SelectItem>
                        {machineOptionsWithSelection.map((machine) => {
                          const label =
                            machine.platform && machine.arch
                              ? `${machine.name} (${machine.platform}/${machine.arch})`
                              : `${machine.name} (${machine.machineId})`;
                          return (
                            <SelectItem
                              key={machine.machineId}
                              id={machine.machineId}
                              textValue={label}
                            >
                              {label}
                            </SelectItem>
                          );
                        })}
                      </Select>
                      {machinesError ? (
                        <p className="cli-info-box__hint">{machinesError}</p>
                      ) : machineOptions.length === 0 ? (
                        <p className="cli-info-box__hint">
                          当前没有可绑定的在线电脑。保留为空时表示只在当前设备本地直连这个 127.0.0.1 地址。
                        </p>
                      ) : (
                        <p className="cli-info-box__hint">
                          选择电脑后，远程 web / 手机端会通过这个 Agent 使用目标机器自己的 127.0.0.1；远程端不会直接访问这个地址。
                        </p>
                      )}
                    </FormField>

                    <div {...stylex.props(modelStyles.cliInfoBox)}>
                      <p {...stylex.props(modelStyles.cliInfoBoxTitle)}>ℹ️ 本地模型绑定说明</p>
                      <ul {...withLiteralClass("agent-create-esc-cli-info-list", modelStyles.cliInfoBoxList)}>
                        <li>这里的 `127.0.0.1` 只对绑定的那台机器自己有效。</li>
                        <li>远程端应通过 Agent 使用模型，而不是直接访问 `127.0.0.1`。</li>
                        <li>这是 machine binding 路径，不需要公开模型域名。</li>
                      </ul>
                    </div>
                  </details>
                )}
              </div>
            )}

            {isCliApi && (
              <div
                {...stylex.props(modelStyles.customApiBox)}
              >
                <FormField label={t("editModelSource.cliTool", "CLI 工具")} {...common}>
                  <Select
                    className={stylex.props(modelStyles.cliSelect).className}
                    selectedKey={(values.cliProvider as string) || DEFAULT_CLI_PROVIDER}
                    onSelectionChange={(key) => {
                      const v = String(key ?? "");
                      set("cliProvider", v as any);
                      set("machineId", "");
                      set("model", "");
                      set("reasoning_effort", null);
                    }}
                  >
                    {CLI_PROVIDER_GROUPS.map((group) => (
                      <SelectGroup key={group.id}>
                        <SelectGroupLabel className="nolo-select-group-label">
                          {group.label}
                        </SelectGroupLabel>
                        {/* 新建只列可新建的 provider（已停用的 gemini 不在其中）；
                            存量 gemini agent 由下方条件项兜住，避免编辑时值被清空。 */}
                        {group.items
                          .filter((opt) =>
                            CREATABLE_CLI_PROVIDERS.includes(opt.value),
                          )
                          .map((opt) => (
                          <SelectItem
                            key={opt.value}
                            id={opt.value}
                            textValue={opt.label}
                          >
                            {opt.label}
                          </SelectItem>
                          ))}
                      </SelectGroup>
                    ))}
                    {initialCliProvider === "gemini" ? (
                      <SelectGroup>
                        <SelectGroupLabel className="nolo-select-group-label">
                          已停用（仅存量）
                        </SelectGroupLabel>
                        <SelectItem
                          id="gemini"
                          textValue="Gemini CLI（gemini，已停用）"
                        >
                          Gemini CLI（gemini，已停用）
                        </SelectItem>
                      </SelectGroup>
                    ) : null}
                  </Select>
                </FormField>

                <FormField label={t("editModelSource.credentialStatus", "凭据状态")} {...common}>
                  <div
                    style={{
                      padding: "8px 12px",
                      borderRadius: "var(--radius-sm)",
                      border: "1px solid var(--border)",
                      backgroundColor: "var(--backgroundTertiary, var(--backgroundSecondary))",
                      fontSize: "var(--fontSize-sm)",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      <span
                        style={{
                          display: "inline-block",
                          width: 8,
                          height: 8,
                          borderRadius: "50%",
                          backgroundColor: "var(--warning, #f59e0b)",
                        }}
                      />
                      <strong style={{ color: "var(--text)" }}>{t("editModelSource.cliUnverified")}</strong>
                    </div>
                    <p style={{ margin: "4px 0 0", fontSize: "var(--fontSize-xs)", color: "var(--textSecondary)", lineHeight: 1.45 }}>
                      {t("editModelSource.cliLoginHint", { command: CLI_LOGIN_COMMANDS[selectedCliProvider] ?? t("editModelSource.cliLoginCommand") })}
                    </p>
                  </div>
                </FormField>

                <FormField label={t("form.model")} required error={errors.model} {...common}>
                  <Select
                    className={stylex.props(modelStyles.cliSelect).className}
                    selectedKey={(values.model as string) || ""}
                    onSelectionChange={(key) =>
                      set("model", String(key ?? ""))
                    }
                  >
                    {cliModels.map((opt) => (

                      <SelectItem
                        key={opt.value}
                        id={opt.value}
                        textValue={opt.label}
                      >
                        {opt.label}
                      </SelectItem>
                    ))}
                  </Select>
                </FormField>

                {cliReasoning.supported && (
                  <FormField
                    label={t("form.reasoningEffort", "推理强度")}
                    error={errors.reasoning_effort}
                    {...common}
                  >
                    {cliReasoning.encodedInModel ? (
                      <p className="cli-info-box__hint">
                        {t(
                          "editModelSource.cliModelTierEncodedHint",
                          "所选模型名称已内置思考档位，无需单独设置推理强度。",
                        )}
                      </p>
                    ) : (
                      <Select
                        className={stylex.props(modelStyles.cliSelect).className}
                        selectedKey={(values.reasoning_effort as string) || ""}
                        onSelectionChange={(key) => {
                          const val = String(key ?? "");
                          set("reasoning_effort", val || null);
                        }}
                      >
                        <SelectItem id="" textValue={t("form.thinkingDefault", "默认")}>
                          {t("form.thinkingDefault", "默认")}
                        </SelectItem>
                        {cliReasoning.levels.map((level) => {
                          const label = t(`form.thinkingDepthOptions.${level}`, level);
                          return (
                            <SelectItem key={level} id={level} textValue={label}>
                              {label}
                            </SelectItem>
                          );
                        })}
                      </Select>
                    )}
                  </FormField>
                )}

                <FormField
                  label={t("editModelSource.cliWorkAuth", "工作权限")}
                  helperText={selectedCliWorkAuthOption?.description}
                  {...common}
                >
                  <Select
                    className={stylex.props(modelStyles.cliSelect).className}
                    selectedKey={currentCliWorkAuth}
                    onSelectionChange={(key) => {
                      const nextPreset = String(key ?? "");
                      if (!isCliWorkAuthorizationPreset(nextPreset)) return;
                      const fields = buildCliWorkAuthorizationFields(nextPreset);
                      set("yolo", fields.yolo);
                      set("interactiveApproval", fields.interactiveApproval);
                      set("runtimeToolPolicy", fields.runtimeToolPolicy ?? null);
                    }}
                  >
                    {CLI_WORK_AUTHORIZATION_OPTIONS.map((opt) => (
                      <SelectItem key={opt.id} id={opt.id} textValue={opt.label}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </Select>
                </FormField>

                <details
                  open={cliMachineOpen}
                  style={{
                    border: "1px solid var(--borderLight, var(--border))",
                    borderRadius: "var(--radius-sm)",
                    padding: "8px 12px",
                    backgroundColor: "var(--backgroundSecondary)",
                  }}
                >
                  <summary
                    onClick={(event) => {
                      // 不依赖 <details> 原生折叠：受控 open + 自己翻转，真实浏览器与测试 DOM 行为一致。
                      event.preventDefault();
                      setCliMachineOpen((v) => !v);
                    }}
                    style={{
                      cursor: "pointer",
                      fontWeight: 600,
                      fontSize: "var(--fontSize-sm)",
                      color: "var(--textSecondary)",
                      userSelect: "none",
                      marginBottom: 8,
                    }}
                  >
                    {values.machineId
                      ? t("editModelSource.cliMachineBound", { machine: selectedMachine?.name ?? values.machineId })
                      : t("editModelSource.cliMachineUnbound")}
                  </summary>
                <FormField label={t("editModelSource.runLocation", "运行位置")} {...common}>
                    <Select
                      className={stylex.props(modelStyles.cliSelect).className}
                      selectedKey={(values.machineId as string) || ""}
                      onSelectionChange={(key) =>
                        set("machineId", String(key ?? ""))
                      }
                    >
                      <SelectItem id="" textValue="本地/服务器默认 CLI 环境">
                        本地/服务器默认 CLI 环境
                      </SelectItem>
                      {machineOptionsWithSelection.map((machine) => {
                        const label =
                          machine.platform && machine.arch
                            ? `${machine.name} (${machine.platform}/${machine.arch})`
                            : `${machine.name} (${machine.machineId})`;
                        return (
                          <SelectItem
                            key={machine.machineId}
                            id={machine.machineId}
                            textValue={label}
                          >
                            {label}
                          </SelectItem>
                        );
                      })}
                    </Select>
                    {machinesError ? (
                      <p className="cli-info-box__hint">{machinesError}</p>
                    ) : machineOptions.length === 0 ? (
                      <p className="cli-info-box__hint">
                        没有检测到支持当前 CLI 的在线电脑。可以先到设置里的“电脑”连接，或继续使用默认 CLI 环境。
                      </p>
                    ) : (
                      <p className="cli-info-box__hint">
                        选择电脑后，这个 Agent 会通过那台电脑上的 CLI 执行。
                      </p>
                    )}
                  </FormField>
                </details>

                <div {...stylex.props(modelStyles.cliInfoBox)}>
                  <p {...stylex.props(modelStyles.cliInfoBoxTitle)}>ℹ️ 使用前提</p>
                  <ul {...withLiteralClass("agent-create-esc-cli-info-list", modelStyles.cliInfoBoxList)}>
                    {selectedCliProvider === "agy" ? (
                      <>
                        <li>已安装 <code>agy</code> CLI 并完成本机登录</li>
                        <li>
                          默认使用 <code>agy --print</code> 执行任务；模型和权限以当前 Antigravity 账号配置为准
                        </li>
                      </>
                    ) : initialCliProvider === "gemini" ? (
                      <>
                        <li>已安装 <code>gemini</code> CLI 并完成本机登录</li>
                        <li>
                          模型可用性与权限以当前 <code>gemini --help</code> 和账号配置为准
                        </li>
                      </>
                    ) : selectedCliProvider === "codex" ? (
                      <>
                        <li>已安装 <code>codex</code> CLI 并完成本机登录</li>
                        <li>
                          默认使用 <code>codex exec</code> 执行任务；模型可用性以当前账号和
                          <code>codex exec --help</code> 为准
                        </li>
                      </>
                    ) : selectedCliProvider === "claude" ? (
                      <>
                        <li>已安装 <code>claude</code> CLI 并完成本机登录</li>
                        <li>
                          默认使用 <code>claude -p</code> 执行任务；模型可用性以当前账号和
                          <code>claude --help</code> 为准
                        </li>
                      </>
                    ) : selectedCliProvider === "qoder" ? (
                      <>
                        <li>已安装 <code>qoder</code> CLI 并完成本机登录</li>
                        <li>
                          默认使用 <code>qoder -p</code> 执行任务；模型可用性以当前账号和
                          <code>qoder --help</code> 为准
                        </li>
                      </>
                    ) : selectedCliProvider === "opencode" ? (
                      <>
                        <li>已安装 <code>opencode</code> CLI 并完成本机登录</li>
                        <li>
                          默认使用 <code>opencode run --format json</code> 执行任务；模型可用性以当前账号和
                          <code>opencode --help</code> 为准
                        </li>
                      </>
                    ) : selectedCliProvider === "grok" ? (
                      <>
                        <li>已安装 <code>grok</code> CLI 并完成本机登录或配置 <code>XAI_API_KEY</code></li>
                        <li>
                          默认使用 <code>grok -p --output-format json --yolo</code> 执行任务；模型可用性以当前账号和
                          <code>grok --help</code> 为准
                        </li>
                      </>
                    ) : selectedCliProvider === "kimi" ? (
                      <>
                        <li>已安装 <code>kimi</code>（Kimi Code CLI）并完成本机登录</li>
                        <li>
                          默认使用 <code>kimi -p --output-format stream-json</code> 执行任务；模型可用性以当前账号和
                          <code>kimi --help</code> 为准
                        </li>
                      </>
                    ) : (
                      <>
                        <li>已安装 <code>gh</code>（GitHub CLI）并登录</li>
                        <li>
                          已安装 Copilot 扩展：
                          <code>gh extension install github/gh-copilot</code>
                        </li>
                        <li>
                          模型可用性与计费以当前 <code>gh copilot -- --help</code> 和账号配额为准
                        </li>
                      </>
                    )}
                    <li>系统提示词会自动作为"角色设定"注入任务</li>
                    <li>CLI agent 会复用模型选择、提示词和最近文本历史，但不走本地工具调用协议</li>
                  </ul>
                </div>
              </div>
            )}
          </>
        )}
    </section>
  );
};

export default ModelSourceSection;