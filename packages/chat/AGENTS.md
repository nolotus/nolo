# packages/chat — Agent 局部指南

继承仓库根 `AGENTS.md` 与 `docs/workflow.md`；本文件仅补充聊天模块边界与子目录结构。

## 职责与子目录地图
- **职责**：对话状态管理、消息列表、前台回合、运行队列、任务图与聊天 Web 组件。
- **核心子目录**：`dialog/`、`foregroundTurn/`、`hooks/`、`messages/`、`queue/`、`runGraph/`、`runtime/`、`task/`、`web/`。
- **公开仓库同步**：本包会同步到公开开源仓库，禁止写入内部私有运维地址、主机名或凭证。

## 硬边界（CI 机械阻断）
- **Web 侧严禁引入服务端或底层存储**（`scripts/ci/prDomainGate.ts`）：`packages/chat/web/` 生产代码禁止 import `server/`、`database-engine/`、`classic-level`、`auth/server/`。
- **禁止反向引用叶应用**（`packages/core/leafAppBoundary.test.ts`）：生产代码严禁 import `server`、`web`、`cli`、`desktop`、`rn`；新增持久化统一走 `database-engine/domainStore`。
- **前端复用与高 ROI 测试**：先查 `packages/render/web/ui/` 与 `packages/chat/web/` 既有组件，默认禁新增纯 UI/CSS/文案 `*.source.test.ts`。

## 最小验证
- Typecheck：`bun run typecheck:web`
- 边界守卫与单测：`bun run test:heavy -- packages/core/leafAppBoundary.test.ts <changed-tests>`
- 跨模块边界：`bun scripts/ci/prDomainGate.ts --files <path1,path2>`（逗号分隔）
