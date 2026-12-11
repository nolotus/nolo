# packages/core — Agent 局部指南

继承仓库根 `AGENTS.md` 与 `docs/workflow.md`；本文件仅补充本包边界与验证口径。

## 职责与子目录地图
- **职责**：全仓最底层零向上依赖基础库（通用类型、前缀、事件、账号会话、文件/表格/数据库辅助原语）。
- **子目录**：`accountSession/`、`chat/`、`chatPortability/`、`db/`、`desktop/`、`events/`、`file/`、`table/`。
- **公开仓库同步**：本包会同步到公开开源仓库，禁止写入内部私有运维地址、主机名或凭证。

## 硬边界（CI 机械阻断）
- **零向上依赖**（`packages/core/coreDependencyBoundary.test.ts` 与 `scripts/ci/prDomainGate.ts`）：生产代码严禁 import 除 `packages/shared` 外的任何工作区包（包括 `database/`、`database-engine/`、`agent-runtime/`、`server/`）。
- **基础包变更放大效应**：修改 `packages/core` 会触发 `typecheck:ci` 全量 7 条 gate，改动务必保持小而清晰。

## 最小验证
- Typecheck：`bun run typecheck:core`
- 边界守卫：`bun run test:heavy -- packages/core/coreDependencyBoundary.test.ts packages/core/leafAppBoundary.test.ts`
- 跨模块边界：`bun scripts/ci/prDomainGate.ts --files <path1,path2>`（逗号分隔）
