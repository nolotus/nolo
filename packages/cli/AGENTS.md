# packages/cli — Agent 局部指南

继承仓库根 `AGENTS.md` 与 `docs/workflow.md`；本文件仅补充本包边界与发布约定。

## 职责与子目录地图
- **职责**：`nolo` CLI 二进制、TUI 与本机命令宿主（0-inbound 叶应用；`packages/core/leafAppBoundary.test.ts` 仅允许 `packages/desktop` 引用 `commandRegistry` 与 `machineCommands`）。
- **核心子目录**：`tui/`（终端 UI）、`client/`（服务端客户端）、`connector/`（浏览器/机器连接器）、`ai/`、`mcp/`、`oauth/`、`automation/`、`diagnostics/`、`i18n/`。

## 硬边界与发布注意
- **公开 npm 包白名单**：本包对外发布为 `nolo-cli` 并同步至公开开源仓库；新增或重命名顶层运行文件时，必须同步核对 `packages/cli/package.json#files`，避免发包漏文件。
- **反双实现漂移**：与 `packages/server` 共享语义的命令/工具参数须复用共享实现或与服务端保持单一真值，不得在 CLI 端静默丢弃 schema 声明的参数。
- **密钥扫描**：`packages/cli/secretScan.ts` 为 pre-commit 密钥扫描真值；测试夹具密钥一律放文件头大写常量并传裸名。

## 最小验证
- Typecheck（基线差分）：`bun scripts/dev/typecheckCli.ts`（`--update-baseline` 仅手动）
- 针对性单测：`bun run test:heavy -- <changed-tests>`
