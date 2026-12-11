/**
 * 派发落点：执行后端硬规则（系统层固定块，四条装配线无条件注入）。
 *
 * 背景（2026-10-23 事故，当时默认沙盒；现 CLI 未点名写型默认宿主且须确认）：沙盒
 * **不兑现宿主的 `cwd`**（见 `dockerSandboxExecutionBackend.ts:807` 的 fail-closed 段：
 * 「本后端不兑现 env / stdin / cwd」），也**不自动继承宿主凭据**；工具与网络能力
 * 取决于就绪环境（不是基础镜像的静态清单）。于是「改这个 worktree」「连上去查线上」
 * 这类任务派进沙盒后，改动落不到调用方的 worktree，宿主凭据也带不过去。
 *
 * 规则本身是**能力条件**而非「一律 local」：服务端 / 浏览器 run 没有宿主执行器，
 * 显式 `local` 会被拒（`server/handlers/agentRun/runtimeTarget.ts` 的
 * `local_target_unsupported`、`startAgentRunTool.ts` 的
 * HOST_EXECUTOR_UNAVAILABLE_MESSAGE），那种场景的出路是已连接的 `machine:<machineId>`。
 *
 * 它讲的是「并行是默认 · 派发纪律」的下一层：同一件事——派发——但问的是
 * 「派到哪个后端执行」。因此本块紧接 `PARALLEL_DISPATCH_DEFAULT_RULE`。
 * 固定常量、无条件拼接，不做工具门控、不做开关：
 * buildSystemPrompt（web/server 交互）、runtimeSystemMessages（agentRun/定时任务）、
 * localLoop（local/desktop/TUI/子任务）、estimateCliContext（上下文估算）。
 * 编译层使用 static；localLoop 无 static 作用域，用 session 占位。
 *
 * 装配线全景与扩展 recipe 见 docs/architecture/system-prompt-assembly.md。
 */
export const DISPATCH_BACKEND_POLICY = [
  "【派发落点 · 执行后端】",
  "按能力条件选执行面（勿一律 `local`）：① 有宿主（CLI/desktop）且改 `cwd` → `runtimeKey: \"local\"` + `allowHostWrites: true`；② 访线上/宿主凭据 → `local` 或已连接 `machine:<machineId>`。",
  "服务端无宿主执行器（`local` 报 `local_target_unsupported`），用 `machine:<machineId>` 或省落点；沙盒不兑现宿主 `cwd`、不继承宿主凭据。CLI 本地写型默认宿主（须 `allowHostWrites: true`，不回落 docker），docker 须显式 `runtimeKey: docker`。",
].join("\n");
