/**
 * "记住"类显式记忆指令的共享剥离正则（overlay.ts 与 runtime.ts 共享）。
 */
export const EXPLICIT_REMEMBER_PREFIX_REGEX =
  /^(你要记住|请记住|以后记住|记住)[，,。.\s:：]*/u;
