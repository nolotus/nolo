import { getAgentInternalCommandEntries } from "./agentInternalCommandEntries";
import { getAppInternalCommandEntries } from "./appInternalCommandEntries";
import { getChromeInternalCommandEntries } from "./chromeInternalCommandEntries";
import { getDialogInternalCommandEntries } from "./dialogInternalCommandEntries";
import { getDocInternalCommandEntries } from "./docInternalCommandEntries";
import type { CommandEntry } from "./cliCommandTypes";
import { getMemoryInternalCommandEntries } from "./memoryInternalCommandEntries";
import { getSkillPackageCommandEntries } from "./skillPackageCommandEntries";
import { getSpaceInternalCommandEntries } from "./spaceInternalCommandEntries";
import { getSystemInternalCommandEntries } from "./systemInternalCommandEntries";
import { getTableInternalCommandEntries } from "./tableInternalCommandEntries";
import { getWorkflowInternalCommandEntries } from "./workflowInternalCommandEntries";

export function getInternalCommandEntries(renderHelpText: () => string): CommandEntry[] {
  return [
    ...getAgentInternalCommandEntries(),
    ...getDialogInternalCommandEntries(),
    ...getDocInternalCommandEntries(),
    // nolo skill list|pull|push|trust|untrust|doctor（B3 Phase 2A）；`skill create-doc` 仍归 doc 组。
    ...getSkillPackageCommandEntries(),
    ...getMemoryInternalCommandEntries(),
    ...getSpaceInternalCommandEntries(),
    ...getTableInternalCommandEntries(),
    ...getAppInternalCommandEntries(),
    ...getWorkflowInternalCommandEntries(),
    // nolo browser (main) / chrome (alias) — connector setup (status|install|reload) + live browser operations.
    ...getChromeInternalCommandEntries(),
    ...getSystemInternalCommandEntries(renderHelpText),
  ];
}
