# packages/web — Agent 局部指南

继承仓库根 `AGENTS.md` 与 `docs/workflow.md`；本文件仅补充 Web 应用壳层边界。

## 职责与结构
- **职责**：Web 应用顶层入口、路由挂载、静态/SSR 壳层与 Bun 侧 Web 辅助（`bun/`）。
- **0-inbound 叶应用**（`packages/core/leafAppBoundary.test.ts`）：严禁其他工作区包的生产代码反向 import `packages/web`。
- **公开仓库同步**：本包会同步到公开开源仓库，禁止写入内部私有运维地址、主机名或凭证。

## 硬边界（CI 机械阻断）
- **严禁引入服务端或底层存储**（`scripts/ci/prDomainGate.ts`）：生产代码禁止 import `server/`、`database-engine/`、`classic-level`、`auth/server/`。
- **前端复用与高 ROI 测试**：复用 `packages/render/web/ui/` 与 `packages/app/` 既有组件和主题 token；改 UI/布局前先写 `Frontend evaluation` 路由说明；默认禁止新增纯 UI/CSS/文案 `*.source.test.ts`。

## 最小验证
- Typecheck：`bun run typecheck:web`
- 边界守卫与单测：`bun run test:heavy -- packages/core/leafAppBoundary.test.ts <changed-tests>`
- 跨模块边界：`bun scripts/ci/prDomainGate.ts --files <path1,path2>`（逗号分隔）
