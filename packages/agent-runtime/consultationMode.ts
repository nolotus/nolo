const CONSULTATION_MODE_BLOCK = [
  "【请教模式 · 平台默认规划 / 执行 / 请教】",
  "简单任务直接做；大投入/不可逆改动前先核前提并询问；反复修不收敛停下重查前提问换路，不擅删回滚、禁擅改当前 agent 的 model/provider。",
  "同工具同输入连续失败 ≥2 次或遇 unsupported/not_supported 停盲试并请教一次，不编造成功或静默降级；费用/能力未知先核查再询问，删除/review/push/发布硬门不变。",
].join("\n");

/** Platform default; builder name and layer id remain compatible across hosts. */
export function buildConsultationModeBlock(): string {
  return CONSULTATION_MODE_BLOCK;
}
