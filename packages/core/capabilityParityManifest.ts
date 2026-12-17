/**
 * 三端能力面一致性真相表（MCP Outbound ↔ CLI ↔ Web Tool / Builtin Skill）。
 *
 * 规则：
 * - 每一个对外暴露的 MCP Outbound 工具都必须在此表登记；
 * - 除显式标注 `exemptReason` 的极少数纯协议工具（如 OAuth 身份查询）外，
 *   必须同时具备对应的 CLI 命令路径与 Web 工具/内置 Skill；
 * - 由 `packages/server/mcp-outbound/capabilityParity.contract.test.ts` 在 CI 中硬校验。
 */

export type CapabilityParityEntry = {
  mcpTool: string;
  domain: "app" | "automation" | "table" | "memory" | "agent" | "space" | "profile" | "skill";
  cli: readonly string[];
  webTools?: readonly string[];
  webSkill?: string;
  exemptReason?: string;
};

export const CAPABILITY_PARITY_MANIFEST: readonly CapabilityParityEntry[] = [
  // ─── App (16) ───
  { mcpTool: "list_apps", domain: "app", cli: ["app", "list"], webTools: ["appList"], webSkill: "nolo-app" },
  { mcpTool: "get_app", domain: "app", cli: ["app", "get"], webTools: ["appRead"], webSkill: "nolo-app" },
  { mcpTool: "create_app", domain: "app", cli: ["app", "create"], webTools: ["appCreate"], webSkill: "nolo-app" },
  { mcpTool: "update_app_metadata", domain: "app", cli: ["app", "metadata"], webTools: ["appMetadataUpdate"], webSkill: "nolo-app" },
  { mcpTool: "read_app_source", domain: "app", cli: ["app", "source", "read"], webTools: ["appFileList", "appFileRead", "appFileSearch"], webSkill: "nolo-app" },
  { mcpTool: "update_app_source", domain: "app", cli: ["app", "source", "update"], webTools: ["appFileWrite", "appFileReplace", "appFileDelete"], webSkill: "nolo-app" },
  { mcpTool: "deploy_app", domain: "app", cli: ["app", "deploy"], webTools: ["appDeploy"], webSkill: "nolo-app" },
  { mcpTool: "get_app_deployment", domain: "app", cli: ["app", "deploy", "status"], webTools: ["appDeployStatus"], webSkill: "nolo-app" },
  { mcpTool: "list_app_deployments", domain: "app", cli: ["app", "deploy", "list"], webTools: ["appDeployList"], webSkill: "nolo-app" },
  { mcpTool: "promote_app_deployment", domain: "app", cli: ["app", "deploy", "promote"], webTools: ["appDeployPromote"], webSkill: "nolo-app" },
  { mcpTool: "delete_app", domain: "app", cli: ["app", "delete"], webTools: ["appDelete"], webSkill: "nolo-app" },
  { mcpTool: "migrate_app", domain: "app", cli: ["app", "migrate"], webTools: ["appMigrate"], webSkill: "nolo-app" },
  { mcpTool: "configure_app_visibility", domain: "app", cli: ["app", "visibility"], webTools: ["appVisibilityConfigure"], webSkill: "nolo-app" },
  { mcpTool: "manage_app_share_links", domain: "app", cli: ["app", "share-links"], webTools: ["appShareLinks"], webSkill: "nolo-app" },
  { mcpTool: "list_app_bindings", domain: "app", cli: ["app", "bindings", "list"], webTools: ["appBindingsList"], webSkill: "nolo-app" },
  { mcpTool: "bind_app_resource", domain: "app", cli: ["app", "bindings", "bind"], webTools: ["appResourceBind"], webSkill: "nolo-app" },
  { mcpTool: "unbind_app_resource", domain: "app", cli: ["app", "bindings", "unbind"], webTools: ["appResourceUnbind"], webSkill: "nolo-app" },
  { mcpTool: "capture_app_screenshot", domain: "app", cli: ["app", "screenshot"], exemptReason: "Outbound MCP & CLI visual self-check via Cloudflare Browser Rendering; Web agents already use cf_browser_render." },

  // ─── Automation (7) ───
  { mcpTool: "automation_list", domain: "automation", cli: ["automation", "list"], webTools: ["listAgentAutomations"], webSkill: "automation" },
  { mcpTool: "automation_get", domain: "automation", cli: ["automation", "get"], webTools: ["getAgentAutomation"], webSkill: "automation" },
  { mcpTool: "automation_create", domain: "automation", cli: ["automation", "create"], webTools: ["createAgentAutomation"], webSkill: "automation" },
  { mcpTool: "automation_update", domain: "automation", cli: ["automation", "update"], webTools: ["updateAgentAutomation"], webSkill: "automation" },
  { mcpTool: "automation_preflight", domain: "automation", cli: ["automation", "preflight"], webTools: ["preflightAgentAutomation"], webSkill: "automation" },
  { mcpTool: "automation_run_now", domain: "automation", cli: ["automation", "run-now"], webTools: ["runAgentAutomationNow"], webSkill: "automation" },
  { mcpTool: "automation_list_runs", domain: "automation", cli: ["automation", "runs"], webTools: ["listAgentAutomationRuns"], webSkill: "automation" },

  // ─── Table (9) ───
  { mcpTool: "table_list", domain: "table", cli: ["table", "list"], webTools: ["tableList"], webSkill: "table" },
  { mcpTool: "table_get_schema", domain: "table", cli: ["table", "schema"], webTools: ["tableGetSchema"], webSkill: "table" },
  { mcpTool: "table_query_rows", domain: "table", cli: ["table", "query"], webTools: ["queryTableRows"], webSkill: "table" },
  { mcpTool: "table_create", domain: "table", cli: ["table", "create"], webTools: ["createTable"], webSkill: "table" },
  { mcpTool: "table_update_rows", domain: "table", cli: ["table", "update-rows"], webTools: ["updateTableRows"], webSkill: "table" },
  { mcpTool: "table_delete_rows", domain: "table", cli: ["table", "delete-rows"], webTools: ["deleteTableRow"], webSkill: "table" },
  { mcpTool: "table_upsert_rows", domain: "table", cli: ["table", "upsert-rows"], webTools: ["tableUpsertRows"], webSkill: "table" },
  { mcpTool: "table_update_schema", domain: "table", cli: ["table", "add-column"], webTools: ["createTable"], webSkill: "table" },
  { mcpTool: "table_delete", domain: "table", cli: ["table", "delete-rows"], webTools: ["deleteTableRow"], webSkill: "table" },

  // ─── Memory (5) ───
  { mcpTool: "list_memories", domain: "memory", cli: ["memory", "list"], webTools: ["listMemories"], webSkill: "memory" },
  { mcpTool: "query_memory", domain: "memory", cli: ["memory", "query"], webTools: ["queryMemory"], webSkill: "memory" },
  { mcpTool: "export_memories", domain: "memory", cli: ["memory", "export"], webTools: ["exportMemories"], webSkill: "memory" },
  { mcpTool: "import_memories", domain: "memory", cli: ["memory", "import"], webTools: ["importMemories"], webSkill: "memory" },
  { mcpTool: "remember_memory", domain: "memory", cli: ["memory", "remember"], webTools: ["rememberMemory"], webSkill: "memory" },

  // ─── Agent Run (4) ───
  { mcpTool: "list_agents", domain: "agent", cli: ["agent", "list"], webTools: ["listAgents"] },
  { mcpTool: "start_agent_run", domain: "agent", cli: ["agent", "run"], webTools: ["startAgentRun"] },
  { mcpTool: "get_agent_run", domain: "agent", cli: ["agent", "run-status"], webTools: ["controlAgentRun"] },
  { mcpTool: "control_agent_run", domain: "agent", cli: ["agent", "run-append"], webTools: ["controlAgentRun"] },
  { mcpTool: "create_agent", domain: "agent", cli: ["agent", "create"], exemptReason: "Web creates owned private agents via the Agent Create UI" },
  { mcpTool: "update_agent", domain: "agent", cli: ["agent", "update"], exemptReason: "Web manages owned agent configuration and runtimeTools via the Agent Edit UI (AdvancedRuntimeSection)" },

  // ─── Space / Doc (3) ───
  { mcpTool: "search", domain: "space", cli: ["space", "search"], webTools: ["search_workspace"], webSkill: "search-all-spaces" },
  { mcpTool: "fetch", domain: "space", cli: ["doc", "read"], webTools: ["read", "readDoc"], webSkill: "doc" },
  { mcpTool: "upsert_space_item", domain: "space", cli: ["doc", "create"], webTools: ["createDoc"], webSkill: "doc" },
  { mcpTool: "space_list", domain: "space", cli: ["space", "list"], webTools: ["search_workspace"], webSkill: "search-all-spaces" },
  { mcpTool: "space_create", domain: "space", cli: ["space", "create"], exemptReason: "Web creates Spaces via Space sidebar UI" },
  { mcpTool: "space_update", domain: "space", cli: ["space", "update"], exemptReason: "Web updates Spaces via Space settings UI" },
  { mcpTool: "space_delete", domain: "space", cli: ["space", "delete"], exemptReason: "Web deletes Spaces via Space settings UI" },
  { mcpTool: "space_merge", domain: "space", cli: ["space", "merge"], exemptReason: "Atomic Space merge exposed via Space CRUD API, CLI, and MCP" },
  { mcpTool: "space_items_list", domain: "space", cli: ["space", "items"], webTools: ["search_workspace"], webSkill: "search-all-spaces" },
  { mcpTool: "space_items_move", domain: "space", cli: ["space", "move"], exemptReason: "Atomic Space item move exposed via Space CRUD API, CLI, and MCP" },
  { mcpTool: "space_items_unlink", domain: "space", cli: ["space", "unlink"], exemptReason: "Atomic Space item unlink exposed via Space CRUD API, CLI, and MCP" },
  { mcpTool: "space_items_delete", domain: "space", cli: ["space", "delete-items"], exemptReason: "Atomic Space item delete exposed via Space CRUD API, CLI, and MCP" },
  { mcpTool: "space_upload_file", domain: "space", cli: ["space", "upload"], exemptReason: "Web uploads files via Space/File upload UI; CLI parity is `nolo space upload`." },
  { mcpTool: "space_create_upload_url", domain: "space", cli: ["space", "upload"], exemptReason: "Web uploads files via Space/File upload UI; CLI parity is `nolo space upload` (two-stage direct binary upload up to 128 MiB)." },

  // ─── Profile (1) ───
  {
    mcpTool: "get_profile",
    domain: "profile",
    cli: ["whoami"],
    exemptReason: "OAuth multi-account identity inspection; Web runtime already carries authenticated user context.",
  },

  // ─── Skill Package (3) ───
  // B3 Phase 3A：技能包外部面。Web 侧目前经 SkillExplore 页面读列表/详情，
  // 尚无同义的 agent web tool，因此本组按 CLI + 页面（而非 web tool）对齐。
  {
    mcpTool: "list_skills",
    domain: "skill",
    cli: ["skill", "list"],
    exemptReason:
      "Web lists skill packages via the SkillExplore page (B3 Phase 2B), not an agent web tool; CLI parity is `nolo skill list`.",
  },
  {
    mcpTool: "get_skill",
    domain: "skill",
    cli: ["skill", "pull"],
    exemptReason:
      "Full package content is fetched to the local machine by `nolo skill pull`; Web shows the same manifest/files in SkillExplore.",
  },
  {
    mcpTool: "upsert_skill",
    domain: "skill",
    cli: ["skill", "push"],
    exemptReason:
      "Local dirs are uploaded by `nolo skill push` (no auto-trust); Web has no skill-package write surface yet.",
  },
];
