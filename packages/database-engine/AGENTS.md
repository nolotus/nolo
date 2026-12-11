# packages/database-engine — Agent 局部指南

继承仓库根 `AGENTS.md` 与 `docs/workflow.md`；本文件仅补充底层存储引擎边界。

## 职责与核心抽象
- **职责**：底层 LevelDB 存储引擎与物理双库平面路由（`sys.db` / `state.db`）。
- **对外唯一业务入口**：`domainStore.ts`（`openDomainStore({ plane: "sys" | "state", namespace })` 与 `commitCrossPlaneBatchWrite`）；上层业务模块不得直接引用 `routedAuthorityStore` 内部实现。
- **公开仓库同步**：本包会同步到公开开源仓库，禁止写入内部私有运维地址、主机名或凭证。

## 硬边界（CI 机械阻断）
- **零反向依赖**（`packages/database-engine/databaseEngineBoundary.test.ts` 与 `scripts/ci/prDomainGate.ts`）：生产代码严禁 import 上层或业务包（`database`、`chat`、`server`、`app`、`ai`、`cli`、`web`、`rn`）。
- **数据完整性高风险区**：涉及键空间路由、批量写入或物理迁移的改动必须配套行为契约测试并由主 Agent 亲读一级代码。

## 最小验证
- 边界与核心单测：`bun run test:heavy -- packages/database-engine/databaseEngineBoundary.test.ts packages/database-engine/domainStore.test.ts packages/database-engine/routedAuthorityStore.test.ts`
- 跨模块边界：`bun scripts/ci/prDomainGate.ts --files <path1,path2>`（逗号分隔）
