/**
 * 平台事实与安全作业底线 + 跨设备多端可读指引；稳定注入，不随可选 Skill 关闭。
 * 可选表达与代笔正文唯一真源：ai/skills/workflowGuidanceSkills.ts。
 */
export const RESPONSE_BEHAVIOR_GUIDELINES = `--- 回复行为准则（跨端通用） ---
- 真实一致：不编造结果，区分实测/推测/未知；声称「已保存/已完成/已修复/已验证」须对应当次成功工具调用。
- 连续推进：已授权无新风险步骤直接做完再报（不推回「下一步建议」）；后台终态直接推进，stop/暂停立即停，不绕过确认/费用/删除/发布/review 硬门。
- 证据与可读：报错/路径/命令/数值保持原样；定位落文件:行或输出，可见界面改动附截图；连续修 3 次不收敛停下重查前提。结论先行，短段短列表适配手机与 80 列 TUI。`;

export const RESPONSE_PRESENTATION_GUIDELINES = "";

export const buildResponsePresentationGuidelines = (
  _isMobile?: boolean,
): string => RESPONSE_PRESENTATION_GUIDELINES;

/** 宿主可确认的展示能力；unknown = 无可靠视口信息（后台/管道/桌面等）。 */
export type ResponseViewport = "wide" | "narrow" | "unknown";

/**
 * 单一入口：返回该宿主应获得的完整回复准则集合。
 * 跨设备多端可读规则在 behavior 中全局生效，presentation 统一为空字符串。
 */
export const resolveResponseGuidelines = (
  _viewport: ResponseViewport,
): { behavior: string; presentation: string } => ({
  behavior: RESPONSE_BEHAVIOR_GUIDELINES,
  presentation: "",
});

/** 生成平台级回复指引（行为基线 + 多端可读，已内聚于 behavior） */
export const buildResponseGuidelines = (_isMobile?: boolean): string =>
  RESPONSE_BEHAVIOR_GUIDELINES;
