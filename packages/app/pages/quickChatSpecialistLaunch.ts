// 专职入口的运行期挂载物（技能引用 + 工具授权）。
//
// 归属说明：本模块只被 QuickChatRuntime 静态引用。Runtime 是懒加载的对话运行时，
// 发送前必然已经加载（占位 composer 点击即进入 runtime），因此这里不需要任何
// await/动态 import 就能保证「专职发送」不额外等一次模块加载。
//
// 为什么不能留在 quickChatFlow.ts：quickChatFlow 位于首页占位 composer 的静态
// 依赖图（QuickChat.tsx 直接 import），把 specialistSkills → skillDocProtocol
// → js-yaml 一并拉进首页首屏（构建产物实测该链 114,383 B raw / 23,465 B gz）。
// 而占位 composer 只用到 slug 表与类型，不需要任何运行期值。
import type { ReferenceItem } from "app/types";
import { asTrimmedString } from "core/trimmedString";
import {
  buildSpecialistRuntimeToolGrants,
  buildSpecialistSkillReference,
  type SpecialistSkillSlug,
} from "ai/skills/specialistSkills";

/**
 * 专职入口落到对话上的挂载物：技能引用（说明书）+ 工具授权（能力包）。
 *
 * 两者必须成套：`app-builder` 的工具由能力包持有、skill 侧 `toolNames` 为空
 * （见 builtinSkillRegistry 的 CAPABILITY_SLUG_COLLISIONS 约定），只挂引用
 * 会得到「有说明书没工具」的入口。
 */
export function buildQuickChatSpecialistLaunchArgs(args: {
  skillSlug: SpecialistSkillSlug;
  userId?: string | null;
}): { extraReferences?: ReferenceItem[]; extraTools?: string[] } {
  const userId = asTrimmedString(args.userId ?? "");
  const extraTools = buildSpecialistRuntimeToolGrants(args.skillSlug);
  return {
    // 技能 page key 是 `page-<userId>-<skillId>`：没有 userId 就没有可挂的页，
    // 此时不伪造引用（buildSpecialistSkillReference 会抛错）。
    ...(userId
      ? { extraReferences: [buildSpecialistSkillReference(args.skillSlug, userId)] }
      : {}),
    ...(extraTools.length > 0 ? { extraTools } : {}),
  };
}
