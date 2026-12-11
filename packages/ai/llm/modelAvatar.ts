// packages/ai/llm/modelAvatar.ts
// Maps provider/model name → lightweight inline SVG Avatar component (zero external icon/UI deps).

import { createElement, type CSSProperties, type ComponentType } from "react";
import {
  BRAND_ICONS,
  GeminiColorIcon,
  createMonoBrandIcon,
  type BrandIconProps,
} from "./providerBrandIcons";

export type LobehubAvatarProps = {
  size?: number | string;
  style?: CSSProperties;
  className?: string;
};
type AvatarCtor = ComponentType<LobehubAvatarProps>;

const scaleSize = (size: number | string, multiple: number) =>
  typeof size === "number" ? size * multiple : `calc(${size} * ${multiple})`;

const createAvatarComponent = (
  IconComp: ComponentType<BrandIconProps>,
  background: string,
  color: string,
  iconMultiple: number
): AvatarCtor => {
  const AvatarComponent: AvatarCtor = (rawProps) => {
    const { size = 40, style, className } = rawProps ?? {};

    return createElement(
      "div",
      {
        "aria-hidden": "true",
        className,
        style: {
          alignItems: "center",
          background,
          borderRadius: "50%",
          color,
          display: "inline-flex",
          flex: "none",
          height: size,
          justifyContent: "center",
          lineHeight: 1,
          overflow: "hidden",
          width: size,
          ...style,
        },
      },
      createElement(IconComp, { size: scaleSize(size, iconMultiple), style: { flex: "none" } })
    );
  };

  return AvatarComponent;
};

// key → BRAND_ICONS name
const KEY_TO_BRAND: Record<string, keyof typeof BRAND_ICONS> = {
  // ── 国际大厂 ─────────────────────────────────────
  openai: "OpenAI",
  claude: "Claude",
  anthropic: "Anthropic",
  gemini: "Gemini",
  google: "Google",
  grok: "Grok",
  xai: "XAI",
  mistral: "Mistral",
  llama: "Meta",
  meta: "Meta",
  perplexity: "Perplexity",
  cohere: "Cohere",
  gemma: "Gemma",
  copilot: "Copilot",

  // ── 中国模型 ─────────────────────────────────────
  glm: "ChatGLM",
  chatglm: "ChatGLM",
  zhipu: "Zhipu",
  kimi: "Kimi",
  moonshot: "Moonshot",
  minimax: "Minimax",
  hailuo: "Hailuo",
  doubao: "Doubao",
  hunyuan: "Hunyuan",
  deepseek: "DeepSeek",
  qwen: "Qwen",
  wenxin: "Wenxin",
  ernie: "Wenxin",
  baichuan: "Baichuan",
  yi: "Yi",
  zeroone: "ZeroOne",
  internlm: "InternLM",
  spark: "Spark",
  iflyt: "Spark",
  stepfun: "Stepfun",
  step: "Stepfun",
  sensenova: "SenseNova",
  sensetime: "SenseNova",
  qingyan: "Qingyan",
  coze: "Coze",
  yuanbao: "Yuanbao",
  tiangong: "Tiangong",
  skywork: "Skywork",

  // ── 推理/托管平台 ─────────────────────────────────
  groq: "Groq",
  together: "Together",
  deepinfra: "DeepInfra",
  fireworks: "Fireworks",
  openrouter: "OpenRouter",
  novita: "Novita",
  sambanova: "SambaNova",
  cerebras: "Cerebras",
  siliconcloud: "SiliconCloud",
  ollama: "Ollama",
  lmstudio: "LmStudio",
  huggingface: "HuggingFace",
  replicate: "Replicate",
};

const _cache: Record<string, AvatarCtor | null> = {};

async function get(key: string): Promise<AvatarCtor | null> {
  if (key in _cache) return _cache[key] ?? null;
  const brand = KEY_TO_BRAND[key];
  if (!brand) return null;
  const def = BRAND_ICONS[brand];
  if (!def) {
    _cache[key] = null;
    return null;
  }
  const IconComp = brand === "Gemini" ? GeminiColorIcon : createMonoBrandIcon(brand);
  const comp = createAvatarComponent(IconComp, def.bg, def.color, def.mult);
  _cache[key] = comp;
  return comp;
}

/**
 * Returns an inline SVG Avatar React component for the model/provider, or null.
 * Caller should fall back to default bot icon when null is returned.
 */
export async function getModelAvatarComponent(
  provider?: string,
  model?: string,
  cliProvider?: string
): Promise<AvatarCtor | null> {
  const m = (model || "").toLowerCase();
  const p = (provider || "").toLowerCase();
  const cliProviderKey = (cliProvider || "").toLowerCase();

  if (cliProviderKey === "gemini") return get("gemini");
  if (cliProviderKey === "copilot") return get("copilot");
  if (cliProviderKey === "codex") return get("openai");
  if (cliProviderKey === "claude") return get("claude");
  if (cliProviderKey === "agy") return get("gemini");
  if (cliProviderKey === "qoder") return get("openai");
  if (cliProviderKey === "opencode") return get("openai");
  if (cliProviderKey === "grok") return get("grok");

  if (m.includes("claude")) return get("claude");
  if (m.includes("gpt") || /\bo\d[-/]/.test(m)) return get("openai");
  if (m.includes("gemini") || m.includes("gemma")) return get("gemini");
  if (m.includes("deepseek")) return get("deepseek");
  if (m.includes("qwen")) return get("qwen");
  if (m.includes("grok")) return get("grok");
  if (m.includes("mistral") || m.includes("mixtral")) return get("mistral");
  if (m.includes("llama") || m.includes("meta/") || m.includes("muse-")) return get("llama");
  if (m.includes("kimi")) return get("kimi");
  if (m.includes("moonshot")) return get("moonshot");
  if (m.includes("minimax") || m.includes("abab")) return get("minimax");
  if (m.includes("glm") || m.includes("chatglm")) return get("glm");
  if (m.includes("doubao")) return get("doubao");
  if (m.includes("hunyuan")) return get("hunyuan");
  if (m.includes("ernie") || m.includes("wenxin")) return get("wenxin");
  if (m.includes("baichuan")) return get("baichuan");
  if (m.includes("yi-") || /^yi\d/.test(m)) return get("yi");
  if (m.includes("internlm")) return get("internlm");
  if (m.includes("spark")) return get("spark");
  if (m.includes("step-") || m.startsWith("step")) return get("stepfun");
  if (m.includes("sensenova") || m.includes("nova-")) return get("sensenova");
  if (m.includes("tiangong")) return get("tiangong");
  if (m.includes("skywork")) return get("skywork");
  if (m.includes("perplexity")) return get("perplexity");
  if (m.includes("command")) return get("cohere");

  // ── 按 provider 匹配 ──────────────────────────────
  // Never surface third-party host branding for ollama-cloud models.
  if (p === "nolo" || p === "ollama-cloud" || p === "ollamacloud") {
    return null;
  }
  const providerKey = p.replace(/[-_\s]/g, "").toLowerCase();
  return (await get(providerKey)) ?? (await get(p)) ?? null;
}
