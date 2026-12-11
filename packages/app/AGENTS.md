# packages/app — Agent 局部指南

继承仓库根 `AGENTS.md` 与 `docs/workflow.md`；本文件仅补充前端边界与复用规则。

## 职责与子目录地图
- **职责**：应用层页面、业务组件、导航、主题、本地优先状态与托管应用前端界面。
- **核心子目录**：`pages/`、`components/`、`managedApps/`、`settings/`、`stateViews/`、`theme/`、`localFirst/`、`hooks/`、`routing/`、`realtime/`、`i18n/`、`web/`。

## 硬边界（`prDomainGate.ts` 与前端规范）
- **严禁引入服务端或底层存储**：`pages/` 与 `components/` 生产代码禁止 import `server/`、`database-engine/`、`classic-level`、`auth/server/`。
- **前端复用优先**（`docs/workflow.md`「前端复用约定」）：新增组件前先查 `packages/render/web/ui/`（如 `modal/Dialog.tsx`、`BaseModal.tsx`）与同业务目录已有组件；样式沿用所在区域的 CSS 变量或 `theme/agentTheme.stylex.ts` token。
- **高 ROI 测试**：默认禁止新增纯 UI/CSS/文案 `*.source.test.ts`；改 UI/布局/视觉交互前先写 `Frontend evaluation` 路由说明。

## 最小验证
- Typecheck：`bun run typecheck:web`
- 针对性单测：`bun run test:heavy -- <changed-tests>`
- 跨模块边界：`bun scripts/ci/prDomainGate.ts --files <path1,path2>`（逗号分隔）
