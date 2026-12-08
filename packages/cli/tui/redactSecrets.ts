/**
 * packages/cli/tui/redactSecrets.ts
 *
 * 兼容 re-export：核心脱敏逻辑已下沉至 packages/core/redactSecrets.ts，
 * 供 CLI/TUI 与 Web/RN 模块共享单一真值实现。
 */
export { redactSecrets, REDACTED, withholdIfSecretLike } from "core/redactSecrets";
