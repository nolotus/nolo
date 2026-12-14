// editor/plugins/normalizeChineseTypography.ts
const CJK_RANGE = "\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF";
const CJK_PUNCT_AFTER_RE = new RegExp(`([${CJK_RANGE}])([,.!?:;])`, "g");
const CJK_PUNCT_BEFORE_RE = new RegExp(`([,.!?:;])([${CJK_RANGE}])`, "g");
const CJK_ALNUM_AFTER_RE = new RegExp(`([${CJK_RANGE}])([A-Za-z0-9])`, "g");
const ALNUM_CJK_BEFORE_RE = new RegExp(`([A-Za-z0-9])([${CJK_RANGE}])`, "g");

const FULL_WIDTH_PUNCT_MAP: Record<string, string> = {
  ",": "，",
  ".": "。",
  "!": "！",
  "?": "？",
  ":": "：",
  ";": "；",
};

export const normalizeChineseTypography = (input: string): string => {
  let text = input;

  // ===== 0. 提前返回：空字符串／全空白没必要处理 =====
  if (!text || !text.trim()) return text;

  // ===== 1. 折叠重复标点：！！ → ！, ？？ → ？ 等 =====
  text = text
    .replace(/[!！]{2,}/g, "！")
    .replace(/[?？]{2,}/g, "？")
    .replace(/[,，]{2,}/g, "，")
    .replace(/[.。]{2,}/g, "。");

  // ===== 2. 半角标点在 CJK 附近时替换成全角 =====
  text = text.replace(
    CJK_PUNCT_AFTER_RE,
    (_, cjk: string, p: string) => cjk + (FULL_WIDTH_PUNCT_MAP[p] ?? p)
  );
  text = text.replace(
    CJK_PUNCT_BEFORE_RE,
    (_, p: string, cjk: string) => (FULL_WIDTH_PUNCT_MAP[p] ?? p) + cjk
  );

  // ===== 3. 全角标点两侧不留空格 =====
  text = text.replace(/\s*([，。！？：；])\s*/g, "$1");

  // ===== 4. 中英文之间、中文与数字之间、数字与英文单位之间自动加空格 =====
  text = text
    .replace(CJK_ALNUM_AFTER_RE, "$1 $2")
    .replace(ALNUM_CJK_BEFORE_RE, "$1 $2")
    // 注意：不会影响 15% / 90°，因为 % 和 ° 不在 [A-Za-z] 范围内
    .replace(/(\d)([A-Za-z])/g, "$1 $2");

  // ===== 5. 收尾：多空格压成单个空格（不动换行）=====
  text = text.replace(/ {2,}/g, " ");

  return text;
};
