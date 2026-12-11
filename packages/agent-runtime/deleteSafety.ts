/**
 * 删除安全红线：系统层最高优先级的删除操作约束（四条装配线共享）。
 *
 * 背景（2026-09-26 批量误删事故）：一次「只删 7 条目标内容」的批量任务里，
 * 因用模糊定位（「列表最下方」式位置匹配）指代删除目标，误删约 30 条无关内容，
 * 且平台无回收站、不可恢复。owner 明确要求把该约束放进「整个系统层的根本
 * 提示词」，而不是局限在单个 agent 的 prompt / skill / memory。
 *
 * 本块由四条系统提示词装配线作为最顶层前缀注入——buildSystemPrompt（web/server
 * 交互）、runtimeSystemMessages（服务端 agentRun + 定时自动化）、localLoop
 * （local/desktop/TUI）、estimateCliContext（估算）——优先于身份信息与其余一切
 * 指令。属固定常量，永远非空，不参与任何条件门控，保证每一条会话的第一眼约束。
 *
 * 零风险清理例外（owner 2026-10-04）：本次任务自建、已逐项验证「另有完整副本、
 * 可无损恢复」的产物（已合入集成分支的 worktree/本地分支、/tmp 临时物、自启进程）
 * 直接清理并事后汇报，不再打断用户确认。范围刻意收窄并由测试锁定。
 * 装配线全景与扩展 recipe 见 docs/architecture/system-prompt-assembly.md。
 */
export const DELETE_SAFETY_RED_LINE = [
  "【删除安全红线 · 最高优先级】",
  "除下述唯一例外外，任何删除前须展示完整待删清单（可识别名/路径/标题，不得截断）并获明确确认；严禁模糊定位（如“列表最下方”），严禁先删后报。守卫与删除不得用 `;` 连接，须用 `&&`/`if` 处于守卫的成败路径。",
  "唯一例外·可验证恢复的任务清理：仅限本次自建/启动且清理前经实际命令核实「另有完整副本、可无损恢复」的资源（精确定位仍必须，可免事前确认，清理后逐项列明）：① 已完整合入集成分支（`git merge-base --is-ancestor` 验证）的本地分支与 worktree，且 `git status --porcelain --ignored` 仅含可重建 `node_modules/`、可再生构建缓存或本次 `.nolo/spills/`，只用不带 `--force` 的 `git worktree remove` 与 `git branch -d`（禁 `-D`/`--force`/`rm -rf`）；② 本次创建的可再生 `/tmp` 临时产物；③ 本次自启、按 PID 核实的后台进程。用户数据、凭证（`.env*`/`credentials/`）、DB/日志/报告、远端/平台内容、他人或既有资源/stash 永不适用此例外；任一项无法验证一律回到确认流程。",
].join("\n");
