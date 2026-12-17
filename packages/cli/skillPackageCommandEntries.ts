/**
 * `nolo skill <sub>` 命令注册（B3 Phase 2A）。
 *
 * 与 `docInternalCommandEntries.ts` 同构：路径声明在这里，运行器懒加载。
 * **不动** 既有 `skill create-doc` / `skill-doc *` 条目——它们仍由 doc 组注册，
 * 这里只追加 list/pull/push/trust/untrust/doctor。
 */
import { createEnvCommand } from "./cliCommandFactories";
import type { CommandEntry } from "./cliCommandTypes";

export function getSkillPackageCommandEntries(): CommandEntry[] {
  return [
    createEnvCommand(["skill", "list"], "List skill packages (local + cloud)", async (args, deps) => {
      const { runSkillListCommand } = await import("./skillPackageCommands");
      return runSkillListCommand(args, { env: deps.env });
    }),
    createEnvCommand(["skill", "pull"], "Pull a skill package from the cloud (no auto-trust)", async (args, deps) => {
      const { runSkillPullCommand } = await import("./skillPackageCommands");
      return runSkillPullCommand(args, { env: deps.env });
    }),
    createEnvCommand(["skill", "push"], "Push a local skill package to the cloud", async (args, deps) => {
      const { runSkillPushCommand } = await import("./skillPackageCommands");
      return runSkillPushCommand(args, { env: deps.env });
    }),
    createEnvCommand(["skill", "trust"], "Trust the local bundleHash of a skill (local only)", async (args, deps) => {
      const { runSkillTrustCommand } = await import("./skillPackageCommands");
      return runSkillTrustCommand(args, { env: deps.env });
    }),
    createEnvCommand(["skill", "untrust"], "Revoke local trust of a skill (local only)", async (args, deps) => {
      const { runSkillUntrustCommand } = await import("./skillPackageCommands");
      return runSkillUntrustCommand(args, { env: deps.env });
    }),
    createEnvCommand(["skill", "doctor"], "Diagnose local skill packages and trust lock", async (args, deps) => {
      const { runSkillDoctorCommand } = await import("./skillPackageCommands");
      return runSkillDoctorCommand(args, { env: deps.env });
    }),
  ];
}
