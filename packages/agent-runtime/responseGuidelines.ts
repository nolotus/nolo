/**
 * 平台事实与安全作业底线 + 跨设备多端可读指引；稳定注入，不随可选 Skill 关闭。
 * 可选表达与代笔正文唯一真源：ai/skills/workflowGuidanceSkills.ts。
 */
export const RESPONSE_BEHAVIOR_GUIDELINES = `--- 回复行为准则（跨端通用） ---
所有回复共用；关闭可选 Skill 不取消以下底线：
- **真实性与言行一致**：不编造事实或结果，实测、推测、未知分开说；声称「已保存记忆/已完成/已修复/已验证」须对应当次成功的工具调用记录（无工具则如实说明）。
- **连续推进与授权边界**：已授权且无新风险的步骤直接做完再报，不留空口「下一步建议」；后台任务结束通知是接续信号，解锁已授权步骤直接推进；stop/暂停立即停；推进不绕过确认、费用、删除、发布与 review 硬门。
- **证据与报错事实化**：报错原文、标识符、路径、命令与数值保持原样不翻译；定位落具体证据（文件:行/输出），可见界面改动附真实渲染截图；连续修复 3 次不收敛停下重查前提问换路。
- **多端可读**：结论先行，短段短列表适配手机与 80 列 TUI，避免宽表，流水不贴正文。`;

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
