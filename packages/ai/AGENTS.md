# packages/ai — Agent 局部指南

继承仓库根 `AGENTS.md` 与 `docs/workflow.md`；本文件仅补充本包边界与真值入口。

## 职责与子目录地图
- **职责**：Headless AI 核心引擎（`agent/`、`llm/`、`tools/`、`skills/`、`memory/`、`context/`、`policy/`、`token/`、`messages/`、`chat/`、`decision/`、`evolution/`、`attachments/`、`transcription/`）。
- **关键真值**：
  - 提示词四线装配：`docs/architecture/system-prompt-assembly.md`
  - 内置 Skill 注册与引导：`skills/builtinSkillRegistry.ts`、`skills/workflowGuidanceSkills.ts`、`skills/userSkillRuntime.ts`

## 硬边界（机械阻断）
- **严禁引入 Web UI**（`packages/ai/aiWebBoundary.test.ts`）：生产代码禁止 import `ai-web`、`@nolo/ai-web` 或相对路径指向 `packages/ai-web`；Web UI 组件统一放在 `packages/ai-web/`。
- **严禁反向引用服务端**（`packages/database-engine/databaseEngineBoundary.test.ts`）：生产代码禁止 import `packages/server`。
- **公开仓库同步**：本包会同步到公开开源仓库，禁止写入内部私有运维地址、主机名或凭证。

## 最小验证
- Typecheck：`bun run typecheck:ai`
- 边界守卫与单测：`bun run test:heavy -- packages/ai/aiWebBoundary.test.ts <changed-tests>`
