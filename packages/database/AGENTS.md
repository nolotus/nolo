# packages/database — Agent 局部指南

继承仓库根 `AGENTS.md` 与 `docs/workflow.md`；本文件仅补充数据层边界与结构。

## 职责与子目录地图
- **职责**：领域数据访问、本地优先同步、键规范、表操作与服务端数据路由辅助。
- **核心子目录**：`actions/`、`authority/`、`browser/`、`client/`、`hooks/`、`server/`、`sync/`、`table/`、`utils/`。
- **公开仓库同步**：本包会同步到公开开源仓库，禁止写入内部私有运维地址、主机名或凭证。

## 硬边界（CI 机械阻断）
- **存储平面抽象**：新增业务持久化统一走 `database-engine/domainStore`（`openDomainStore`），禁止直接 import `database-engine/routedAuthorityStore` 或新增 `database-engine/storeBatchCompat`。
- **禁止反向引用叶应用**（`packages/core/leafAppBoundary.test.ts`）：生产代码严禁 import `server`、`web`、`cli`、`desktop`、`rn`。

## 最小验证
- 边界守卫与单测：`bun run test:heavy -- packages/core/leafAppBoundary.test.ts <changed-tests>`
- 跨模块边界：`bun scripts/ci/prDomainGate.ts --files <path1,path2>`（逗号分隔）
