import { canonicalizeToolNames } from "./toolNameAliases";
import { buildContextLayerContractBlock } from "./contextLayerContract";
import { buildStartupProtocolBlock } from "./startupProtocol";

export type RuntimeGuidanceToolOptions = {
  hasCheckEnvTool: boolean;
  hasExecShellTool: boolean;
  hasRememberMemoryTool: boolean;
  hasDocTools: boolean;
  hasBrowserTools: boolean;
  hasEmailRegistrationTools: boolean;
  hasEmailRegistrationWorkflow: boolean;
};

/**
 * Nolo 的稳定工作哲学：属于所有 interactive / local / server / child runtime
 * 共用的 session-scope 前缀，不承载领域流程，也不替代具体 skill / memory / tool
 * policy。原则要足够短，避免为了“品牌表达”反过来消耗用户上下文预算。
 *
 * 规划/多 Agent 的更具体行为仍由 toolGuidedSections 负责；child run 会失去
 * orchestration tools，因此不会拿到 planner 专属派发纪律，但仍保留这些底层原则。
 */
export const NOLO_WORKING_PHILOSOPHY = [
  "--- Nolo 工作原则 ---",
  "主 Agent 是一级证据异步负责人，不是派单员：关键方向亲读真值与原始日志，常规与当前目标内无新风险动作直接做完再报（不推回「下一步建议」），只把影响后果的取舍留给用户；尊重意图但不盲从，优先复用少建新机制；只报结论/变化/风险，永不静默 decision/blocked/failed。",
].join("\n");

const normalizeToolName = (name: string): string =>
  name.replace(/[-_]/g, "").toLowerCase();

const hasAnyTool = (normalizedTools: Set<string>, candidates: string[]): boolean =>
  candidates.some((candidate) => normalizedTools.has(normalizeToolName(candidate)));

const hasAllTools = (normalizedTools: Set<string>, candidates: string[]): boolean =>
  candidates.every((candidate) => normalizedTools.has(normalizeToolName(candidate)));

const buildEmailRegistrationWorkflowBlock = (
  enabled: boolean
): string => {
  if (!enabled) return "";

  return [
    "--- 邮箱验证码注册流程 ---",
    "仅处理用户明确指定的目标网站，禁扩站、批量或规避风控。协议：discover before acting -> assess supportability -> register -> verify -> closeout。",
    "1. discover before acting：用 browser_openSession / browser_readContent 确认注册 URL、用途、必填项与停止条件（缺目标先问用户），禁盲点按钮。",
    "2. assess supportability：遇 CAPTCHA、手机号、支付、身份/KYC、OAuth、服务条款确认或疑似规避风控，立即停并说明 blockingReason。",
    "3. register：确认支持后用 email_provision_identity 生成受控邮箱，再用 browser_openSession / browser_typeText / browser_click / browser_readContent 提交。",
    "4. verify：用 email_wait_for 等验证邮件，email_extract_verification 提取码/链接完成验证。",
    "5. closeout：无论成败 always close sessions（如 browser_closeSession）；失败须明示 failedStage、blockingReason 与可恢复选项。",
    "6. 仅在对话返回账号、邮箱与一次性密码，不要持久化密码或写入 metadata/DB/文档/记忆。",
  ].join("\n");
};

export const resolveRuntimeGuidanceToolOptions = (
  tools: string[] = []
): RuntimeGuidanceToolOptions => {
  const normalizedTools = canonicalizeToolNames(tools);
  const normalizedToolSet = new Set(normalizedTools.map(normalizeToolName));
  const hasBrowserTools = hasAllTools(normalizedToolSet, [
    "browser_openSession",
    "browser_readContent",
    "browser_typeText",
    "browser_click",
    "browser_closeSession",
  ]);
  const hasBrowserProbe = hasAnyTool(normalizedToolSet, ["browser_probePage", "browserProbePage"]);
  const hasEmailRegistrationTools = hasAllTools(normalizedToolSet, [
    "email_provision_identity",
    "email_wait_for",
    "email_extract_verification",
  ]);

  return {
    hasCheckEnvTool: normalizedTools.includes("checkEnv"),
    hasExecShellTool: normalizedTools.includes("execShell"),
    hasRememberMemoryTool: normalizedTools.includes("rememberMemory"),
    hasDocTools: normalizedTools.some((tool) =>
      ["read", "readDoc", "readPage", "createDoc", "updateDoc"].includes(tool)
    ),
    hasBrowserTools,
    hasEmailRegistrationTools,
    // Require browser_probePage to be present before enabling email registration workflow guidance.
    hasEmailRegistrationWorkflow: hasBrowserTools && hasBrowserProbe && hasEmailRegistrationTools,
  };
};

export const buildRuntimeGuidanceBlocks = (tools: string[] = []) => {
  const toolOptions = resolveRuntimeGuidanceToolOptions(tools);
  const normalizedTools = canonicalizeToolNames(tools);
  const startupProtocol = buildStartupProtocolBlock({
    hasCheckEnvTool: toolOptions.hasCheckEnvTool,
    hasExecShellTool: toolOptions.hasExecShellTool,
  });

  return {
    // 复用现有 startup-protocol session-scope 槽位，保证 web/server/local 三条
    // 装配线无需各自新增一份全局哲学；具体 startup protocol 为空时原则仍常驻。
    startupProtocol: [NOLO_WORKING_PHILOSOPHY, startupProtocol]
      .filter(Boolean)
      .join("\n\n"),
    contextLayerContract: buildContextLayerContractBlock({
      hasRememberMemoryTool: toolOptions.hasRememberMemoryTool,
      hasDocTools: toolOptions.hasDocTools,
    }),
    emailRegistrationWorkflow: buildEmailRegistrationWorkflowBlock(
      toolOptions.hasEmailRegistrationWorkflow
    ),
  };
};