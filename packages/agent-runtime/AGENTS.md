# packages/agent-runtime — Agent 局部指南

继承仓库根 `AGENTS.md` 与 `docs/workflow.md`；本文件仅补充本包边界与入口。

## 职责与结构
- **职责**：Headless Agent 运行时核心（运行循环、Run Envelope、工具面编译、Provider/MCP 适配、OAuth 与能力声明、事实底线 `responseGuidelines.ts`）。
- **子目录**：`capabilities/`、`oauth/`、`docker/`、`cursor/`、`devin/`、`__bench__/`、`testFixtures/`（根目录文件较多，改动前先用 `rg` 定位已有实现，避免重复造轮子）。
- **公开仓库同步**：本包会同步到公开开源仓库，禁止写入私有运维地址、内部主机名或凭证。

## 硬边界（CI 机械阻断）
- **存储平面**：业务持久化一律使用 `database-engine/domainStore` 的 `openDomainStore({ plane: "sys" | "state", namespace })`；禁止直接 import `database-engine/routedAuthorityStore` 或新增 `database-engine/storeBatchCompat`。
- **上下文缓存不变量**：凡触及提示词拼装、历史消息投影、截断/摘要或 tool 输出落盘的改动，必须保证相同历史输入跨轮次逐字节稳定（隐式熵不得落入稳定前缀，见 `.agents/skills/nolo-review/SKILL.md`）。

## 最小验证
- Typecheck：`bun run typecheck:agent-runtime`
- 针对性单测：`bun run test:heavy -- <changed-tests>`
- 跨模块边界：`bun scripts/ci/prDomainGate.ts --files <path1,path2>`（逗号分隔）
