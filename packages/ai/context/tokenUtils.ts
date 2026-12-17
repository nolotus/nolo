// ai/context/tokenUtils.ts

/**
 * 简单的 Token 估算工具。
 *
 * 规则：
 * - 中文字符（U+4E00..U+9FA5, U+3400..U+4DBF）：约 1.5 tokens/字
 * - 英文及其他字符：约 0.25 tokens/字符（即 4 字符 ≈ 1 token）
 *
 * 这是一个粗略估算，精确值需要使用 tiktoken 等库。
 */

/**
 * 估算文本的 Token 数量（零分配单遍 charCodeAt 扫描，避免大上下文下正则 .match 分配数万字符串数组）。
 */
export const estimateTokenCount = (text: string): number => {
    const len = text ? text.length : 0;
    if (len === 0) return 0;

    let chineseChars = 0;
    for (let i = 0; i < len; i++) {
        const code = text.charCodeAt(i);
        if (
            (code >= 0x4e00 && code <= 0x9fa5) ||
            (code >= 0x3400 && code <= 0x4dbf)
        ) {
            chineseChars++;
        }
    }
    const otherChars = len - chineseChars;

    // 中文 1.5 token/字，其他 0.25 token/字符
    return Math.ceil(chineseChars * 1.5 + otherChars * 0.25);
};

/**
 * 估算多个文本的 Token 总数
 */
export const estimateTotalTokens = (texts: (string | undefined | null)[]): number => {
    let sum = 0;
    for (let i = 0; i < texts.length; i++) {
        const text = texts[i];
        if (text) sum += estimateTokenCount(text);
    }
    return sum;
};

/**
 * 格式化 Token 数量为可读字符串
 * 例如：1500 -> "1.5k", 150000 -> "150k"
 */
export const formatTokenCount = (count: number): string => {
    if (!Number.isFinite(count) || count <= 0) return "0";
    if (count < 1000) return String(count);
    if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
    return `${Math.round(count / 1000)}k`;
};

/**
 * 计算 Token 使用百分比
 */
export const calcTokenUsagePercent = (used: number, total: number): number => {
    if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0 || used <= 0) return 0;
    return Math.min(100, Math.round((used / total) * 100));
};

/**
 * Context 分配建议阈值
 * - References/Space Context 不应超过总量的 40%
 * - 为对话历史和用户输入预留 40%
 * - 为系统提示预留 10%
 * - 为输出预留 10%
 */
export const CONTEXT_BUDGET = {
    REFERENCES_MAX_PERCENT: 40, // References + Space Context 最大占比
    HISTORY_RESERVE_PERCENT: 40, // 为对话历史预留
    SYSTEM_RESERVE_PERCENT: 10, // 系统提示预留
    OUTPUT_RESERVE_PERCENT: 10, // 输出预留
};

/**
 * 判断 Token 使用是否超过警告阈值
 */
export const isTokenUsageWarning = (usedPercent: number): boolean => {
    return usedPercent > CONTEXT_BUDGET.REFERENCES_MAX_PERCENT;
};

/**
 * 判断 Token 使用是否严重超标
 */
export const isTokenUsageCritical = (usedPercent: number): boolean => {
    return usedPercent > 60; // 超过 60% 可能影响对话历史
};

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

/**
 * 按最大 UTF-16 码元数从头部截断，绝不在代理对中间切开（避免孤立高代理项破坏上游 UTF-8/JSON）。
 */
export const sliceUtf16SafeHead = (text: string, maxCodeUnits: number): string => {
    if (!text || !Number.isFinite(maxCodeUnits) || maxCodeUnits <= 0) return "";
    const end = Math.min(text.length, Math.floor(maxCodeUnits));
    if (end <= 0) return "";
    if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))) {
        return text.slice(0, end - 1);
    }
    return text.slice(0, end);
};

/**
 * 按最大 UTF-16 码元数从尾部截断，绝不在代理对中间切开（避免孤立低代理项破坏上游 UTF-8/JSON）。
 */
export const sliceUtf16SafeTail = (text: string, maxCodeUnits: number): string => {
    if (!text || !Number.isFinite(maxCodeUnits) || maxCodeUnits <= 0) return "";
    const keep = Math.min(text.length, Math.floor(maxCodeUnits));
    if (keep <= 0) return "";
    const start = text.length - keep;
    if (start > 0 && isHighSurrogate(text.charCodeAt(start - 1)) && isLowSurrogate(text.charCodeAt(start))) {
        return text.slice(start + 1);
    }
    return text.slice(start);
};
