/**
 * Nolo Agent 专属 Skill 物化挂载器（供 `agy acp --add-dir` 与 `gemini --include-directories` 加载）。
 *
 * 背景：
 * Direct API 模式下 Nolo 在运行时通过 `loadSkill` 工具或 system prompt patch 注入内置/Agent 绑定技能；
 * ACP 模式下子进程（`agy` / `gemini`）直接从工作区与附加目录的 `.agents/skills/<slug>/SKILL.md` 发现技能。
 * 本模块把当前 Agent 配置中显式启用（`required` / `recommended` / `enabled`）且尚未存在于本地工作区
 * `.agents/skills/` 下的 Nolo 内置技能，按内容哈希物化到确定性缓存目录，返回可传给 `addDirs` 的根目录。
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import {
  resolveBuiltinSkillEntry,
  resolveBuiltinSkillPage,
} from "../../skills/builtinSkillRegistry";
import {
  resolveAgentSkillConfig,
  type AgentSkillConfigSource,
} from "../../tools/agentSkillConfig";

export interface MaterializeAcpSkillsOptions {
  agentKey?: string;
  agentConfig?: unknown;
  workspaceRoot: string;
  env?: Record<string, string | undefined>;
}

const MOCK_CLI_BIN_ENV_VARS = [
  "AGY_BIN",
  "GEMINI_BIN",
  "OPENCODE_BIN",
  "KIMI_BIN",
  "COPILOT_BIN",
  "QODER_BIN",
  "GROK_BIN",
  "CLAUDE_BIN",
  "CODEX_BIN",
] as const;

function getMockCliBinSignature(
  env?: Record<string, string | undefined>,
): string | null {
  const active: string[] = [];
  for (const key of MOCK_CLI_BIN_ENV_VARS) {
    const value = env?.[key]?.trim() || process.env[key]?.trim();
    if (value) active.push(`${key}=${value}`);
  }
  if (active.length === 0) return null;
  return createHash("sha256").update(active.join("\0")).digest("hex").slice(0, 12);
}

function resolveSkillCacheBaseDir(env?: Record<string, string | undefined>): string | null {
  const override = (
    env?.NOLO_ACP_SKILL_CACHE_DIR ?? process.env.NOLO_ACP_SKILL_CACHE_DIR
  )?.trim();
  if (override === "off" || override === "0" || override === "false") return null;
  if (override) return override;
  const mockSig = getMockCliBinSignature(env);
  if (mockSig) {
    return join(tmpdir(), `nolo-acp-mock-${process.pid}-${mockSig}`, "acp-skills");
  }
  const noloHome = env?.NOLO_HOME?.trim() || process.env.NOLO_HOME?.trim() || join(homedir(), ".nolo");
  return join(noloHome, "cache", "acp-skills");
}

function sanitizeSlug(slug: string): string {
  return slug.replace(/[^a-zA-Z0-9._-]/g, "-").replace(/^-+|-+$/g, "");
}

export function materializeAcpAgentSkillsDir(
  options: MaterializeAcpSkillsOptions,
): string | null {
  const baseDir = resolveSkillCacheBaseDir(options.env);
  if (!baseDir) return null;

  const rawSource: AgentSkillConfigSource | null =
    options.agentConfig && typeof options.agentConfig === "object"
      ? ("rawRecord" in (options.agentConfig as Record<string, unknown>) &&
        (options.agentConfig as { rawRecord?: unknown }).rawRecord &&
        typeof (options.agentConfig as { rawRecord?: unknown }).rawRecord === "object"
          ? ((options.agentConfig as { rawRecord: AgentSkillConfigSource }).rawRecord)
          : (options.agentConfig as AgentSkillConfigSource))
      : null;

  if (!rawSource) return null;

  const skillConfig = resolveAgentSkillConfig(rawSource);
  const toMaterialize: Array<{ slug: string; content: string }> = [];
  const seenSlugs = new Set<string>();

  for (const [identifier, mode] of Object.entries(skillConfig)) {
    if (mode === "disabled") continue;
    const entry = resolveBuiltinSkillEntry(identifier);
    if (!entry || seenSlugs.has(entry.slug)) continue;
    seenSlugs.add(entry.slug);

    const safeSlug = sanitizeSlug(entry.slug);
    if (!safeSlug) continue;

    // 本地工作区已存在同名技能时以本地工作区为准，避免重复同名覆盖。
    const workspaceSkillPath = join(options.workspaceRoot, ".agents", "skills", safeSlug, "SKILL.md");
    if (existsSync(workspaceSkillPath)) continue;

    const page = resolveBuiltinSkillPage(entry.skillId);
    const body = page?.content?.trim();
    if (!body) continue;

    const hasFrontmatter = body.startsWith("---\n");
    const rendered = hasFrontmatter
      ? body
      : `---\nname: ${safeSlug}\ndescription: ${entry.title || safeSlug}\n---\n\n${body}\n`;

    toMaterialize.push({ slug: safeSlug, content: rendered });
  }

  if (toMaterialize.length === 0) return null;

  toMaterialize.sort((a, b) => a.slug.localeCompare(b.slug));
  const hash = createHash("sha256");
  for (const item of toMaterialize) {
    hash.update(item.slug);
    hash.update("\0");
    hash.update(item.content);
    hash.update("\0");
  }
  const digest = hash.digest("hex").slice(0, 16);
  const agentPrefix = sanitizeSlug(options.agentKey || "agent") || "agent";
  const mountRoot = join(baseDir, `${agentPrefix}-${digest}`);
  const markerFile = join(mountRoot, ".materialized");

  if (existsSync(markerFile)) {
    return mountRoot;
  }

  try {
    for (const item of toMaterialize) {
      const skillDir = join(mountRoot, ".agents", "skills", item.slug);
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(skillDir, "SKILL.md"), item.content, "utf8");
    }
    writeFileSync(markerFile, String(Date.now()), "utf8");
    return mountRoot;
  } catch {
    return null;
  }
}
