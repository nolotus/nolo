/**
 * 派发选人：候选可用性与速度（系统层固定块，四条装配线无条件注入）。
 *
 * 背景（2026-11-03 事故）：编排者依据 11 分钟前的「antigravity 额度耗尽」结论，
 * 跳过了当时已恢复 available 的 fast 候选，把长任务派给了额度不可见
 * （`availabilityStatus=unverified` / `no_quota_snapshot`）的通道。规则本身早就写在
 * 「选人」里，但**执行时没做重扫**——所以这条不落在记忆层，落在提示固定块里，
 * 与 `PARALLEL_DISPATCH_DEFAULT_RULE`、`DISPATCH_BACKEND_POLICY` 同级。
 *
 * 它讲的是「派给谁」，紧接着讲「什么时候派」的并行块与讲「派到哪个后端」的后端块。
 * 固定常量、无条件拼接，不做工具门控、不做开关。
 *
 * 装配线：buildSystemPrompt（web/server 交互）、runtimeSystemMessages（agentRun/定时任务）、
 * localLoop（local/desktop/TUI/子任务）、estimateCliContext（上下文估算）。
 * 新增装配线必须同步注入，见 docs/architecture/system-prompt-assembly.md。
 */
export const DISPATCH_CANDIDATE_POLICY = [
  "【派发选人 · 可用性与速度】",
  "每次派发前重读本次 `listAgents` 可用性（禁复用过期额度耗尽/冷却结论）；长任务（>30 次工具调用）留意 `availabilityStatus`=unverified/no_quota_snapshot 的中途 402 风险（不自动阻断）。",
  "速度只认 `listAgents.speedContext` 实测（过门后同档优先 `firstOutput` 小、次 `tps`；无样本标速度未知，禁引外部基准/自造 tier）。不因更快绕开平台扣费、429 知情权、作者回避、review 与删除/推送硬门。",
].join("\n");
