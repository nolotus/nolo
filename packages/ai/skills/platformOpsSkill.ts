/**
 * Platform-owned `nolo-platform-ops` built-in skill（四端通用平台资源操作路由）。
 *
 * 解决的问题：Space / Dialog / Table / Agent / Secret / Memory 等平台资源操作属于
 * 低频按需场景，不应长期占用常驻系统提示词或常驻工具 Schema。四端统一通过本内置
 * skill 按需加载：
 * - CLI / Desktop（有 execShell）：优先 Shell-First，直接通过 `nolo` 子命令操作；
 * - Web / Server（无本地 shell）：按需发现并调用对应平台工具。
 */
import {
  buildSkillDocMarkdown,
  type SkillDocConfig,
} from "./skillDocProtocol";

export const PLATFORM_OPS_SKILL_SLUGS = ["nolo-platform-ops"] as const;

export type PlatformOpsSkillSlug = (typeof PLATFORM_OPS_SKILL_SLUGS)[number];

function deterministicId(prefix: string, seed: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  const suffix = h.toString(36).toUpperCase().padStart(14, "0");
  return (prefix + suffix).slice(0, 26);
}

export function buildPlatformOpsSkillId(slug: PlatformOpsSkillSlug): string {
  return deterministicId("01SK", slug);
}

export function buildPlatformOpsSkillPageKey(
  userId: string,
  slug: PlatformOpsSkillSlug,
): string {
  return `page-${userId}-${buildPlatformOpsSkillId(slug)}`;
}

const PLATFORM_OPS_DESCRIPTION =
  "四端通用的 Nolo 平台资源操作路由（Space / Dialog / Table / Agent / Secret / Memory）：CLI/Desktop 优先 Shell-First 调 `nolo` 子命令，Web/Server 走延迟发现平台工具。触发词：space、dialog、table、agent、secret、表、空间、对话记录、平台资源。";

const PLATFORM_OPS_BODY = `# Nolo 平台资源操作路由（四端通用）

按当前宿主能力选择路径，避免为低频操作常驻冗余工具：

## 1. CLI / Desktop 端（有 \`execShell\` → Shell-First）
优先直接运行 \`nolo\` CLI 子命令（\`--json\` 获取结构化真值）：
- **Agent / 通道**：\`nolo agent list\`、\`nolo agent create ... --api-key vault-cred-...\`
- **凭据**：\`nolo secret list --json\`、\`nolo secret run --with <name> -- <cmd>\`（禁 \`nolo secret get\` 或直读 \`secrets.json\`）
- **Space / Dialog / Table**：\`nolo space ...\`、\`nolo dialog ...\`、\`nolo table ...\`（不确定子命令时先 \`nolo <cmd> --help\`）
- **后台进程**：长服务用 \`launchProcess\`，有限任务用 \`execShell(background: true)\`，停进程前先 \`listProcesses\` 核实归属

## 2. Web / Server 端（无本地 shell → 按需工具发现）
通过运行时延迟工具发现按需加载对应工具：
- **Space / Dialog**：\`readSpace\`、\`listDialogs\`、\`readDialog\`、\`queryDialogsBySubjectRef\`、\`deleteDialogs\`（删除须先列清单并获明确确认）
- **Table**：\`queryTableRows\`、\`createTable\`、\`addTableRow\`
- **Agent / Memory**：\`listAgents\`、\`readAgent\`、\`queryMemory\`、\`rememberMemory\`、\`deleteMemory\`（物理删除仅限用户明确要求且经 \`confirmed: false\` 预检确认）

## 3. 通用安全硬门
- 删除任何用户/平台资源前须先展示完整待删清单并获明确确认；
- 不编造 ID、URL 或执行结果，一切以当次工具/命令真实输出为准。
`;

export function buildPlatformOpsSkillConfig(
  slug: PlatformOpsSkillSlug = "nolo-platform-ops",
): SkillDocConfig {
  return {
    version: "0.1",
    id: buildPlatformOpsSkillId(slug),
    name: "Nolo 平台资源操作路由",
    description: PLATFORM_OPS_DESCRIPTION,
    kind: "skill",
    triggerMode: "explicit",
    toolNames: [],
  };
}

export function buildPlatformOpsSkillContentBySlug(
  slug: PlatformOpsSkillSlug = "nolo-platform-ops",
): string {
  return buildSkillDocMarkdown({
    skillConfig: buildPlatformOpsSkillConfig(slug),
    body: PLATFORM_OPS_BODY,
  });
}
