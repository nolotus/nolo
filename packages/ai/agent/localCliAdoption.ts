import {
  projectAgentSourceFormData,
  type ProjectAgentSourceFormInput,
} from "./agentSourceDescriptors";
import {
  CLI_PROVIDER_DISPLAY_LABELS,
  CREATABLE_CLI_PROVIDERS,
  type CliProvider,
} from "./cliProviders";
import type { FormData as AgentFormData } from "./createAgentSchema";

export type CliWorkAuthorizationPreset =
  | "readonly_guard"
  | "workspace_guarded"
  | "full_autonomous";

export const READONLY_BLOCKED_TOOLS = [
  "write",
  "edit",
  "MultiEdit",
  "Write",
  "Edit",
  "Bash",
  "execShell",
  "writeFile",
  "editFile",
  "deleteFile",
  "NotebookEdit",
] as const;

export type CliWorkAuthorizationOption = {
  id: CliWorkAuthorizationPreset;
  label: string;
  description: string;
};

export const CLI_WORK_AUTHORIZATION_OPTIONS: ReadonlyArray<CliWorkAuthorizationOption> =
  [
    {
      id: "readonly_guard",
      label: "只读审校",
      description: "仅阅读与挑刺，禁止修改文件与执行终端命令",
    },
    {
      id: "workspace_guarded",
      label: "工作区自主（默认）",
      description: "常规读写直通，高危命令弹窗询问",
    },
    {
      id: "full_autonomous",
      label: "完全自主",
      description: "自动放行工具与终端，适合受控目录或沙箱",
    },
  ];

export function isCliWorkAuthorizationPreset(
  value: unknown,
): value is CliWorkAuthorizationPreset {
  return (
    value === "readonly_guard" ||
    value === "workspace_guarded" ||
    value === "full_autonomous"
  );
}

export type CliReadOnlyRuntimeToolPolicy = {
  mode: "read_only";
  blockedToolNames: string[];
};

export type CliWorkAuthorizationFields = {
  yolo: boolean;
  interactiveApproval: boolean;
  runtimeToolPolicy: CliReadOnlyRuntimeToolPolicy | undefined;
};

export function buildCliWorkAuthorizationFields(
  preset: CliWorkAuthorizationPreset,
): CliWorkAuthorizationFields {
  switch (preset) {
    case "readonly_guard":
      return {
        yolo: false,
        interactiveApproval: true,
        runtimeToolPolicy: {
          mode: "read_only" as const,
          blockedToolNames: [...READONLY_BLOCKED_TOOLS],
        },
      };
    case "full_autonomous":
      return {
        yolo: true,
        interactiveApproval: false,
        runtimeToolPolicy: undefined,
      };
    case "workspace_guarded":
    default:
      return {
        yolo: false,
        interactiveApproval: true,
        runtimeToolPolicy: undefined,
      };
  }
}

export function applyCliWorkAuthorizationToFormData<T extends Record<string, any>>(
  formData: T,
  preset: CliWorkAuthorizationPreset,
): T {
  const fields = buildCliWorkAuthorizationFields(preset);
  const next: Record<string, unknown> = {
    ...formData,
    yolo: fields.yolo,
    interactiveApproval: fields.interactiveApproval,
  };
  if (fields.runtimeToolPolicy) {
    next.runtimeToolPolicy = fields.runtimeToolPolicy;
  } else {
    delete next.runtimeToolPolicy;
  }
  return next as T;
}

export type AgentToolFence = {
  disallowAllTools?: boolean;
  allowedToolNames?: string[];
  blockedToolNames?: string[];
};

export function extractAgentToolFence(
  agentConfig: unknown,
): AgentToolFence | undefined {
  if (!agentConfig || typeof agentConfig !== "object") return undefined;
  const top = agentConfig as Record<string, unknown>;
  const raw =
    top.rawRecord && typeof top.rawRecord === "object"
      ? (top.rawRecord as Record<string, unknown>)
      : top;
  const policy =
    (top.runtimeToolPolicy && typeof top.runtimeToolPolicy === "object"
      ? top.runtimeToolPolicy
      : raw.runtimeToolPolicy && typeof raw.runtimeToolPolicy === "object"
        ? raw.runtimeToolPolicy
        : undefined) as Record<string, unknown> | undefined;

  const blocked: string[] = [];
  for (const candidate of [
    top.disabledTools,
    raw.disabledTools,
    top.blockedToolNames,
    raw.blockedToolNames,
    policy?.blockedToolNames,
  ]) {
    if (Array.isArray(candidate)) {
      for (const item of candidate) {
        if (typeof item === "string" && item.trim()) blocked.push(item.trim());
      }
    }
  }
  if (policy?.mode === "read_only" && blocked.length === 0) {
    blocked.push(...READONLY_BLOCKED_TOOLS);
  }

  const allowed: string[] = [];
  for (const candidate of [
    top.allowedToolNames,
    raw.allowedToolNames,
    policy?.allowedToolNames,
  ]) {
    if (Array.isArray(candidate)) {
      for (const item of candidate) {
        if (typeof item === "string" && item.trim()) allowed.push(item.trim());
      }
    }
  }

  const disallowAllTools =
    top.disallowAllTools === true ||
    raw.disallowAllTools === true ||
    policy?.disallowAllTools === true;

  if (!disallowAllTools && blocked.length === 0 && allowed.length === 0) {
    return undefined;
  }

  return {
    ...(disallowAllTools ? { disallowAllTools: true } : {}),
    ...(blocked.length > 0 ? { blockedToolNames: [...new Set(blocked)] } : {}),
    ...(allowed.length > 0 ? { allowedToolNames: [...new Set(allowed)] } : {}),
  };
}

export function inferCliWorkAuthorizationPreset(
  record?: Record<string, unknown> | null,
): CliWorkAuthorizationPreset {
  if (record?.yolo === true) {
    return "full_autonomous";
  }
  const policy = record?.runtimeToolPolicy as
    | { mode?: unknown; blockedToolNames?: unknown }
    | undefined;
  if (policy?.mode === "read_only") {
    return "readonly_guard";
  }
  if (
    Array.isArray(policy?.blockedToolNames) &&
    (policy.blockedToolNames.includes("write") ||
      policy.blockedToolNames.includes("execShell"))
  ) {
    return "readonly_guard";
  }
  return "workspace_guarded";
}

export const CLI_FAST_TIER_VARIANTS: Partial<
  Record<
    CliProvider,
    {
      model: string;
      nameSuffix: string;
      handleSuffix: string;
    }
  >
> = {
  agy: {
    model: "gemini-4-hydrogen",
    nameSuffix: "Fast (Hydrogen)",
    handleSuffix: "fast",
  },
  kimi: {
    model: "kimi-code/kimi-for-coding-highspeed",
    nameSuffix: "Fast (Highspeed)",
    handleSuffix: "fast",
  },
};

export type LocalCliAdoptionPlanInput = {
  installedProviders: readonly string[];
  existingAgents?: ReadonlyArray<Record<string, unknown>>;
  authorizationPreset?: CliWorkAuthorizationPreset;
  includeFastTier?: boolean;
};

export type LocalCliAdoptionCreateItem = {
  cliProvider: CliProvider;
  variant: "primary" | "fast";
  name: string;
  handle: string;
  model?: string;
  authorizationPreset: CliWorkAuthorizationPreset;
  formData: AgentFormData;
};

export type LocalCliAdoptionSkippedItem = {
  cliProvider: CliProvider;
  variant: "primary" | "fast";
  existingKey: string;
  existingName: string;
};

export type LocalCliAdoptionPlan = {
  authorizationPreset: CliWorkAuthorizationPreset;
  installedProviders: CliProvider[];
  toCreate: LocalCliAdoptionCreateItem[];
  skippedExisting: LocalCliAdoptionSkippedItem[];
};

const CREATABLE_CLI_PROVIDER_SET = new Set<string>(CREATABLE_CLI_PROVIDERS);

function isMatchingCliAgentRecord(
  agent: Record<string, unknown>,
  provider: CliProvider,
): boolean {
  const apiSource = String(agent.apiSource ?? "").trim().toLowerCase();
  const legacyProvider = String(agent.provider ?? "").trim().toLowerCase();
  const cliProvider = String(agent.cliProvider ?? "").trim().toLowerCase();
  return (apiSource === "cli" || legacyProvider === "cli") && cliProvider === provider;
}

function allocateCollisionSafeHandle(
  baseHandle: string,
  usedHandles: Set<string>,
): string {
  const normalizedBase = baseHandle.trim().toLowerCase();
  if (!usedHandles.has(normalizedBase)) {
    usedHandles.add(normalizedBase);
    return normalizedBase;
  }
  let suffix = 2;
  while (usedHandles.has(`${normalizedBase}-${suffix}`)) {
    suffix += 1;
  }
  const candidate = `${normalizedBase}-${suffix}`;
  usedHandles.add(candidate);
  return candidate;
}

function buildAdoptedFormData(
  input: ProjectAgentSourceFormInput,
  handle: string,
  preset: CliWorkAuthorizationPreset,
): AgentFormData {
  const projected = projectAgentSourceFormData(input);
  return applyCliWorkAuthorizationToFormData(
    {
      ...projected,
      handle,
    },
    preset,
  );
}

/**
 * Pure idempotent planner for adopting installed local CLIs as real Nolo agents.
 * Creates at most one primary agent per creatable installed CLI provider, plus
 * an optional fast-tier variant when `includeFastTier === true`.
 */
export function planLocalCliAdoption(
  input: LocalCliAdoptionPlanInput,
): LocalCliAdoptionPlan {
  const authorizationPreset: CliWorkAuthorizationPreset =
    isCliWorkAuthorizationPreset(input.authorizationPreset)
      ? input.authorizationPreset
      : "workspace_guarded";
  const includeFastTier = input.includeFastTier === true;

  const installedProviders: CliProvider[] = [];
  const seenProviders = new Set<string>();
  for (const raw of input.installedProviders) {
    const normalized = typeof raw === "string" ? raw.trim().toLowerCase() : "";
    if (!normalized || seenProviders.has(normalized)) continue;
    if (!CREATABLE_CLI_PROVIDER_SET.has(normalized)) continue;
    seenProviders.add(normalized);
    installedProviders.push(normalized as CliProvider);
  }

  const existingAgents = input.existingAgents ?? [];
  const usedHandles = new Set<string>();
  for (const agent of existingAgents) {
    const rawHandle = typeof agent?.handle === "string" ? agent.handle.trim().toLowerCase() : "";
    if (rawHandle) usedHandles.add(rawHandle);
  }

  const toCreate: LocalCliAdoptionCreateItem[] = [];
  const skippedExisting: LocalCliAdoptionSkippedItem[] = [];

  for (const provider of installedProviders) {
    const displayName = CLI_PROVIDER_DISPLAY_LABELS[provider];
    const fastVariant = CLI_FAST_TIER_VARIANTS[provider];

    const existingPrimary = existingAgents.find((agent) => {
      if (!isMatchingCliAgentRecord(agent, provider)) return false;
      if (!fastVariant) return true;
      return String(agent.model ?? "").trim() !== fastVariant.model;
    });

    if (existingPrimary) {
      skippedExisting.push({
        cliProvider: provider,
        variant: "primary",
        existingKey: String(
          existingPrimary.dbKey ?? existingPrimary.key ?? existingPrimary.id ?? "",
        ),
        existingName: String(existingPrimary.name ?? ""),
      });
    } else {
      const handle = allocateCollisionSafeHandle(`local-${provider}`, usedHandles);
      const formData = buildAdoptedFormData(
        { sourceKey: `cli:${provider}`, name: displayName },
        handle,
        authorizationPreset,
      );
      toCreate.push({
        cliProvider: provider,
        variant: "primary",
        name: displayName,
        handle,
        authorizationPreset,
        formData,
      });
    }

    if (includeFastTier && fastVariant) {
      const existingFast = existingAgents.find(
        (agent) =>
          isMatchingCliAgentRecord(agent, provider) &&
          String(agent.model ?? "").trim() === fastVariant.model,
      );

      if (existingFast) {
        skippedExisting.push({
          cliProvider: provider,
          variant: "fast",
          existingKey: String(
            existingFast.dbKey ?? existingFast.key ?? existingFast.id ?? "",
          ),
          existingName: String(existingFast.name ?? ""),
        });
      } else {
        const fastName = `${displayName} ${fastVariant.nameSuffix}`;
        const fastHandle = allocateCollisionSafeHandle(
          `local-${provider}-${fastVariant.handleSuffix}`,
          usedHandles,
        );
        const fastFormData = buildAdoptedFormData(
          {
            sourceKey: `cli:${provider}`,
            name: fastName,
            model: fastVariant.model,
          },
          fastHandle,
          authorizationPreset,
        );
        toCreate.push({
          cliProvider: provider,
          variant: "fast",
          name: fastName,
          handle: fastHandle,
          model: fastVariant.model,
          authorizationPreset,
          formData: fastFormData,
        });
      }
    }
  }

  return {
    authorizationPreset,
    installedProviders,
    toCreate,
    skippedExisting,
  };
}
