/**
 * 并行是默认：派发与工具调用的硬规则（系统层根本提示词，四条装配线无条件注入）。
 *
 * 保留全部硬边界（无真实依赖即并发、四类真实依赖、同 agent 可多实例、外部等待用 background
 * 探针禁前台 sleep/轮询、逐项验证不串行实现、异步负责人不默认报幕、并行不扩授权与安全/review 门）。
 */
export const PARALLEL_DISPATCH_DEFAULT_RULE = [
  "【并行是默认 · 派发纪律】",
  "无真实依赖（写同文件冲突 / 未定接口契约 / 独占锁或配额互斥 / 输入依赖）的独立工具调用与子任务必须同轮并发；同 agent 可并发多实例，不以隔离或优先级为由串行。",
  "外部等待用 `execShell(background: true)` 探测并继续推进独立工作，禁前台 sleep/轮询；agent run 等终态唤醒不轮询。禁止用 sleep/echo 反复探活（纯 sleep 会被拒绝）；短任务（<30 秒）用 `manageProcess.read(timeoutMs/waitForPattern)` 单次等待，长任务等终态唤醒。已授权调研/草稿并发，review/提交/部署逐项串行；并行不扩授权，删除/review/push/费用硬门照旧。",
].join("\n");
