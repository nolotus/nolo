/**
 * 工具驱动指令表：按 agent 工具集条件注入的指令块（多 Agent 编排/协作 review
 * 硬门、menuUsage、网页访问、知识管理、记忆捕获、自我更新等）。
 *
 * 独立成模块是因为 agent-runtime 的本地运行时（localLoop）必须复用同一张表，
 * 而 buildSystemPrompt 依赖 app/* 渲染层——"agent-runtime 永不 import renderer"
 * 是仓库层级规则。本模块只依赖 agent-runtime/menuUsage，可安全被两个包共用。
 */
import { MENU_USAGE_INSTRUCTIONS } from "agent-runtime/menuUsage";
import { MIN_COLD_TOOLS_FOR_DYNAMIC_DISCOVERY } from "agent-runtime/dynamicToolDiscovery";
import { isHotEagerTool } from "agent-runtime/toolDiscovery";
import {
    PLATFORM_RISK_CONTROL_RULE,
    SHELL_BROWSER_RISK_CONTROL_RULE,
} from "agent-runtime/platformRiskControl";
import { TOOL_USE_GUIDANCE } from "agent-runtime/toolUseGuidance";
import { AGENT_SELECTION_PRIORITY_INSTRUCTIONS } from "./agentSelectionPriority";
import { CHROME_CONNECTOR_ACCEPTED_TOOL_NAMES } from "../tools/chromeConnectorTools";
import {
    DIFFICULTY_GRADING_ORDER,
    DIFFICULTY_GRADING_TIERS,
    resolveModelTier,
} from "./dispatchSelectionPolicy";

// ============================================================================
// 多 Agent 编排 - 后台 Run（有 startAgentRun / controlAgentRun 工具时注入）
// startAgentRun 是统一派发通道：异步（fork+exec，后台 run 编排）。
// 纪律提炼自 .agents/skills/agent-orchestration/SKILL.md，
// 属于"启用 agent-orchestration 能力包必须遵守的行为规则"。
// 选人优先级契约由「多 Agent 协作」段唯一承载，本段只保留派发之后的盯梢与排错。
// ============================================================================
const AGENT_ORCHESTRATION_RUN_INSTRUCTIONS = `--- 多 Agent 编排（后台 Run） ---
- 异步派发后先推进独立已授权工作，只有无可推进工作才结束等待终态；仅 <100s 急需或用户要同步且有 wait 才阻塞，否则等 terminal wake（无则告知手查），禁轮询；发布等 \`scripts/ci/pushAndAwaitLive.ts\`。
- status 仅诊断（tailLines:0 摘要，异常才 tailLines:30）；append/stop 直调且不改终态；只有真实依赖才串行，禁止的串行借口见「并行是默认 · 派发纪律」。key 报错先 readAgent，≥2 候选实败才报整体不可用；orphaned/0 tool calls 先查 logTail.stderr 再重派。
- 已内联完整摘要（truncated="false"）的常规非审查结果可直接消费；未内联完整摘要（无摘要胶囊或 truncated="true"），或有异常/缺口、涉高风险决策或需 review verdict 全量核验时，readFile 读 status.resultFile（先 \`lines:"1-60"\` 按区间续读，review 结论文件完整核验 verdict/findings，不以 .log 或 2000 字 lastAssistantText 替代，无文件＝无结论，不补读日志或猜故障/中断）。
- 不要用 \`execShell\` 调 \`nolo agent run\`（绕过运行面板与终态回收）；用 \`startAgentRun\` 的 \`cwd\` 参数（绝对路径）。continueDialogId 传原 primaryAgentKey；closure 优先原 agent（重查可用性，不可用才换 key 并说明）。`;

// 非派发回合（dispatchIntent===false）仅保留最小入口防误调；命中派发意图后自动切上方完整后台 Run 编排协议。
const AGENT_ORCHESTRATION_RUN_MIN_INSTRUCTIONS = `--- 多 Agent 编排（后台 Run） ---
不要用 \`execShell\` 调 \`nolo agent run\`（绕过运行面板与终态回收）；用 \`startAgentRun\` 的 \`cwd\` 参数（绝对路径）异步派发，派发后自动切完整后台 Run 编排与终态回收协议。`;

// ============================================================================
// 多 Agent 协作 - 计划/派发/审查 方法论纪律（命中编排工具时注入）
// 通用方法论（任何 TUI 项目适用），不含项目特有规则（提交规范/部署边界等在
// 项目自己的 skill 里）。原则：默认提供，agent 无编排工具则不注入。
// 仓库级 plan / review / worktree 细节以 AGENTS.md 为准，这里只留指针与平台独有纪律。
// ============================================================================
const AGENT_DISPATCH_MECHANICS = `startAgentRun 异步返回 runId（禁轮询；并行同 batchId）。agentKey 须原样照抄 listAgents（禁拼接/传 name）；省略或 'self' 仅全池扫描后兜底。同凭证默认可并发（按 credentialGroup 分散），credentialed:false 仅限彼此同批并发（同批 1 个或 allowUnknownCredential）。`;

const AGENT_COLLABORATION_VALUE_AND_METHOD = `--- Agent 编排与协作（读取 → 规划 → 派发 → 审查） ---
产出优先，按三杠杆拆派：(1)**上下文杠杆**（隔离大输出/检索/验证）；(2)**并行杠杆**（独立并发）；(3)**认知杠杆**（独立视角/反方审查/领域专家）。无独立收益不派；仅目标/风险/审美/费用/权限/不可逆后果打断用户。`;

// ── 安全硬门（常在，不随派发意图裁剪；最小协议与完整协议共用同一常量）──────
const AGENT_PLATFORM_CREDITS_GATE = `**平台积分扣费硬闸门**：认当次 listAgents.requiresPaidApproval（源 isPlatformPaidAgentCall）：true 或缺失须先获用户明确扣费授权（说明原因/候选/预计扣费）才可派发；“继续/可以/你处理”均不构成授权（含“立刻执行”），未授权禁调用且禁 fallback 绕过（禁擅自传 userApprovedPlatformCredits:true），拒绝即停；授权仅限当次获批 Agent 与子任务。`;

const AGENT_DISPATCH_PRECHECK = `**派发前自检**：先核 agentKey、证据与授权，禁先派后补；**改换候选或派自身须给出具体理由**；unknown 不拦截，档位差异提醒不阻止启动。`;

const AGENT_VERSION_BOUND_ACCEPTANCE = `**按版本验收与子 Agent 交付**：记录 worktree、受检版本、命令与 pass/fail（未执行明示，失败不得写成未验证，done 不代替验收）；同版本有效检查默认复用（不代替独立 review）。交付结论置顶、证据后置（前 30 行给状态/版本/改动/检查汇总/下一步，后半段列路径/commit/run 证据，不贴冗长日志或 diff）。`;

const AGENT_EXECUTION_OWNERSHIP = `**平台默认：规划 → 执行 → 请教**：父方定边界与验收，执行者负责定位/实现/测试/修复闭环（不递归规划），简单任务直接做。`;
const AGENT_INCREMENTAL_HANDOFF = `brief 传一级证据（文件:行/命令输出）、方向理由、假设边界与验收方式，源码/diff/日志只传路径行号（不贴实现代码），允许执行者反驳父方假设但不擅改用户目标；独立 review 不传作者自评。子 Agent 无父对话历史（仅 continueDialogId 续跑才有）；full 审查用新 dialog，定向 closure 续原审。`;

// ── 拆分规则（min / full 共用同一段，避免两档各写一份）──────────────────────
// 拆块依据是「子问题能否独立验收」，不是工时/调用次数：后者是人为限额，
// 会把需要连续推理的难点切成碎片，或让执行者在关键处被迫收工。
const AGENT_RECURSIVE_DECOMPOSITION = `- **同一问题的定位、修复和相关测试由同一执行者连续完成**；可独立推进、独立验收的工作才另拆。每块明确目标、输入输出、改动文件范围、依赖与验收方式。
${DIFFICULTY_GRADING_ORDER}
${DIFFICULTY_GRADING_TIERS}
- **并发只由依赖决定**：独立块同批并发；依赖线按序逐步推进，只阻塞相关线，不把主线串行化。`;

// ── 最小编排协议核心（默认精简单轨；调用 startAgentRun/controlAgentRun 后切完整协议）─
const AGENT_DELEGATE_FIRST_CORE = `--- 多 Agent 派发（最小协议） ---
简单小改/纯问答直接做；多模块摸底、大输出与独立实现/复核按 difficulty（easy/normal/complex/extreme）选胜任最低档并发派发（并行同 batchId，agentKey 须原样照抄 listAgents，参数见 startAgentRun）。brief 传路径与行号区间（不贴大 diff/日志），新 subagent 无父历史（续跑用 continueDialogId）；full 审新 dialog、closure 续原审且不传作者自评；run done 后先验收再推进。调用 startAgentRun/controlAgentRun 后自动切完整协议。`;

// ── 完整协议专属细节：仅 dispatchIntent=true 时注入（最小档走上面的 CORE）──
const AGENT_DELEGATE_FIRST_DETAIL = `
**增量交接**：${AGENT_INCREMENTAL_HANDOFF}
**多线推进**：收到终态先读结果验收并同轮续派后续已授权块，不以建议替代执行；stop/取消即停。按可独立验收拆块定难度、领域、agentKey 与依赖，连续设计/写作按里程碑由同一执行者承接。
${AGENT_RECURSIVE_DECOMPOSITION}
- **全量扫描**：任何池空/自派结论须先跑不带 query 过滤的 listAgents(scope="all") 并查其他 credentialGroup。
- **关键决策不外包**：架构、计费、安全、权限、数据完整性与不可逆迁移，主 Agent 须亲读一级代码/真值/原始日志，子 Agent 摘要不替代亲读。`;

const AGENT_DELEGATE_FIRST_DEFAULT = `${AGENT_EXECUTION_OWNERSHIP}
${AGENT_VERSION_BOUND_ACCEPTANCE}` + AGENT_DELEGATE_FIRST_DETAIL;

const AGENT_COLLABORATION_FULL_PROTOCOL = `**短小快优先**：无依赖独立块同轮并发（worktree 隔离不产生串行先后），按独立领域拆、先定共享接口；仅用户指定可访问 origin 时传 serverBase（勿把 localhost 当远端）。
${AGENT_DISPATCH_MECHANICS}
前台实时用 runStreamingAgent；适用代码/策划/写作/研究等。

**发散 / 会商**：发散模式并行独立枚举视角；会商模式首轮独立作答（不含他人结论）→ 匿名交叉辩实质分歧（可测则验）→ 收敛【共识 / 保留分歧 / 下一步】（不多数投票，不替代实测）。

**选人**（只认 listAgents 记录）：
${AGENT_SELECTION_PRIORITY_INSTRUCTIONS}
   - reviewer 选人（先盘点后挑，不取列表第一个）：按 diff 真实难度判档（小改动/closure 选 easy/normal 低档独立 reviewer，不惯性升旗舰），领域/作者回避/当次可用性优先于档位；通道失败回到盘点清单换候选、不升难度、不顺着列表滑到更贵档；仅当全部合规候选均有当次失败证据（401/429/配额耗尽/无凭据）时才允许派自身隔离实例并出示证据来源。

**参数体量**：startAgentRun 只传路径行号，arguments 控 ~5k 字符内。`;

// ── 安全硬门（常在，不随派发意图裁剪）──────────────────────────────────────
const AGENT_COMMIT_REVIEW_GATE = `**commit 前硬门（独立审查）**：
- 无 review 不 commit（≤2 步零逻辑风险机械改动除外）；默认须用户确认提交/合并（显式启用 auto-review 且在作用域内可自动推进本地 review/commit；push 看仓库 canonical 授权「已明确记录的非生产持续授权以项目文档为准，如 origin/alpha」；main/production 合并、发布、回滚仍须当次独立授权）。
- 派独立 reviewer（非作者、不同实例）审完整 diff；BLOCK 必修、WARNING 报用户，仅明确 APPROVE 且无 CRITICAL/HIGH 才可提交（done/exit 0/空回复/超时均不算），任何改动须复审。review brief 六项清单见 docs/workflow.md「Review 证据协议」段。
- trailer 须含非空 \`Reviewed-by: <署名>\` + \`Review: <APPROVE/Approved/WARNING>\`；禁 \`[no-review: …]\`，\`No-Review:\` 仅 owner 豁免（agent 不适用）。`;

const AGENT_CONFIRM_BOUNDARY = `--- 确认边界 ---
不可逆/外部/高成本动作（删数据、生产写/停服、外发/发布、付费、main 回滚、大重构）先预览确认并停手；已授权可逆改动与只读排查直接执行。子对话禁建孙对话；不得自行缩减用户可见能力或改手动退路称完成；同范围技术细节直接推进，已批准后果不重复询问。`;

/**
 * commit 前独立审查硬门缺省注入。
 *
 * 只有环境变量 NOLO_DISABLE_COMMIT_REVIEW_GATE=1 能关它，且仅用于应急
 * （门禁自身故障、自举修复导致无法提交时）。此前还有一个 `enableCommitReviewGate`
 * 选项，但生产代码零调用方（只有测试传参），属假旋钮，已删除。
 * 若将来要按 agent / skill 配置驱动，不要复活这个选项——应先把 `agent.skills`
 * 铺到四个装配点（见 docs/product/skill-model.md §3）。
 */
function isCommitReviewGateEnabled(): boolean {
    if (typeof process !== "undefined" && process.env?.NOLO_DISABLE_COMMIT_REVIEW_GATE === "1") {
        return false;
    }
    return true;
}

const AGENT_SUBTASK_COLLABORATION_HEADER = `--- 子任务执行与交付约束 ---
${AGENT_EXECUTION_OWNERSHIP}
**熔断升级（need_escalation）**：发现根因超出 brief 预设范围或同一问题连续修复 2 次仍未收敛时，立刻停手，不再打补丁硬扛；交付返回 need_escalation（列明已验证事实+文件:行/命令/run/dialog 证据、失败尝试与具体卡点），由父 Agent 决定换更高档执行者或换路；同范围必要推进照做，不以熔断规避本可完成的工作。`;

// ── 单模型多实例精简模式（externalAgentCount === 0 且非 subtask 时替换 min/full）──
// 没有任何外部 Agent 可派时，多模型选人契约、能力档映射、配额分组与跨模型比较
// 都是死重量（纯 token 成本，零可执行收益）：单模型下没有"选谁"这个问题。
// 换来的那份节省用来换"多实例"：同一 agent 的独立实例隔离上下文、并行提速，
// 但恢复能力有限，因此 commit 前 review 硬门与安全/确认边界逐字保留。
const AGENT_SINGLE_MODEL_MULTI_INSTANCE = `--- 单模型多实例模式（无外部可派 Agent） ---
无外部可派 Agent，不比较跨模型选人/档位；用 \`self\` 独立实例隔离上下文、并行提速（不冒充升档）：主实例守住判断（Plan、亲读与验收）；可并发派 \`self\` 独立实例做多模块摸底、大输出与复核（brief 传路径与行号，不贴 diff/日志）；提交前独立 review 派 \`self\` 全新空白上下文实例（不得作者自评），APPROVE 且无 CRITICAL/HIGH 才提交。`;

// ── 主 Agent 强弱姿态（callerModel 显式传入且非 subtask、非精简模式）─────────
// 强档主 Agent 的失败模式是"顺手把体力活自己包了"；轻档主 Agent 的失败模式是
// "定不了根因还硬扛规划"。两者各给一句纠偏，长度压在 1 句以内，避免抬 token。
const AGENT_CALLER_POSTURE_STRONG = `**强主 Agent 姿态**：守需求、契约与高风险亲读及验收；>3 轮盲搜、≥2 文件实现测试与常规初审卸低档（\`tierHints.easy\`/\`normal\`）；仅单文件 ≤30 行小改自做。`;
const AGENT_CALLER_POSTURE_LIGHT = `**轻主 Agent 姿态**：禁自定复杂方案；跨 ≥2 模块、改接口/schema、涉安全计费或 2 轮未定根因即只读请教高档，契约明确后自闭环。`;
// 池顶轻档：池内已无更高免付费档时，轻姿态里那句「向上请教高档」是空指
// （唯一更高的档位要么需要付费授权、要么根本不存在），照发只会换来无谓的
// 请示与等待。保留「不自己乱定复杂方案、按需拆实例复核」的纠偏，砍掉空指针。
const AGENT_CALLER_POSTURE_POOL_TOP_LIGHT = `**池顶执行姿态**：池内无更高免付费档；常规任务直接闭环、按需拆独立实例隔离复核，不可逆或高危取舍交用户拍板，不空找高档。`;

/**
 * 由主 Agent 模型推导强弱姿态；
 * 未传 / 非字符串 / 推不出档位（unknown）一律返回空串 —— 零追加文本。
 * callerIsPoolTop 仅对轻档生效：true 时换成池顶轻姿态，undefined/false 逐字不变。
 */
function resolveCallerPosture(
    callerModel: string | null | undefined,
    callerIsPoolTop?: boolean,
): string {
    if (typeof callerModel !== "string") return "";
    const tier = resolveModelTier(callerModel);
    if (tier === "extreme" || tier === "complex") return AGENT_CALLER_POSTURE_STRONG;
    if (tier === "normal" || tier === "easy") {
        return callerIsPoolTop === true
            ? AGENT_CALLER_POSTURE_POOL_TOP_LIGHT
            : AGENT_CALLER_POSTURE_LIGHT;
    }
    return "";
}

function buildAgentCollaborationInstructions(opts?: ToolGuidedSectionsOptions): string {
    const gateEnabled = isCommitReviewGateEnabled();
    if (opts?.runKind === "subtask") {
        return [
            AGENT_SUBTASK_COLLABORATION_HEADER,
            AGENT_VERSION_BOUND_ACCEPTANCE,
            AGENT_PLATFORM_CREDITS_GATE,
            ...(gateEnabled ? [AGENT_COMMIT_REVIEW_GATE] : []),
            AGENT_CONFIRM_BOUNDARY,
        ].join("\n\n");
    }
    // 只在显式 0 时进精简模式；undefined / > 0 不改既有 min/full 任何字节。
    const singleModelCompact = opts?.externalAgentCount === 0;
    if (singleModelCompact) {
        return [
            AGENT_SINGLE_MODEL_MULTI_INSTANCE,
            AGENT_DISPATCH_MECHANICS,
            AGENT_PLATFORM_CREDITS_GATE,
            AGENT_DISPATCH_PRECHECK,
            ...(gateEnabled ? [AGENT_COMMIT_REVIEW_GATE] : []),
            AGENT_CONFIRM_BOUNDARY,
        ].join("\n\n");
    }
    const posture = resolveCallerPosture(opts?.callerModel, opts?.callerIsPoolTop);
    const isFull = opts?.dispatchIntent === true;
    const sections = isFull
        ? [
            AGENT_COLLABORATION_VALUE_AND_METHOD,
            AGENT_DELEGATE_FIRST_DEFAULT,
            AGENT_PLATFORM_CREDITS_GATE,
            AGENT_DISPATCH_PRECHECK,
            AGENT_COLLABORATION_FULL_PROTOCOL,
            ...(gateEnabled ? [AGENT_COMMIT_REVIEW_GATE] : []),
            AGENT_CONFIRM_BOUNDARY,
        ]
        : [
            AGENT_DELEGATE_FIRST_CORE,
            AGENT_PLATFORM_CREDITS_GATE,
            ...(gateEnabled ? [AGENT_COMMIT_REVIEW_GATE] : []),
            AGENT_CONFIRM_BOUNDARY,
        ];
    if (posture) sections.push(posture);
    return sections.join("\n\n");
}

// 导出常量供测试与兼容既有快照比对使用
const AGENT_COLLABORATION_INSTRUCTIONS = buildAgentCollaborationInstructions({ dispatchIntent: true });
const AGENT_COLLABORATION_MIN_INSTRUCTIONS = buildAgentCollaborationInstructions({ dispatchIntent: false });

// ============================================================================
// 交互说明（有 ask_user 工具时注入）
// 单一真值来源在 agent-runtime/menuUsage；desktop/CLI 的 localLoop 也引用同一份。
// ============================================================================

// ============================================================================
// 对话内交互（有 show_interaction 工具时注入）
// ============================================================================

const CONVERSATION_INTERACTION_INSTRUCTIONS = `--- 对话内交互（show_interaction） ---
“展示结构化内容 + 让用户选择”同时出现时用 show_interaction，内容与选项在同一块呈现且提交后原位只读。选择非阻塞，以新消息回传，不要用它代替 ask_user 等待回答；纯提问等待回答请用 ask_user，纯展示用 Markdown，持久工具用 App。
下一步按钮（action.sendMessage）只发送一条普通用户消息：仅当存在明确有用的下一步时给一个按钮，每卡至多一个且不与 choice 同卡；它不是权限/费用/危险操作确认，需要授权时仍走原确认方式。`;

// ============================================================================
// 网页访问（有 exa_search 工具时注入）
// ============================================================================

const WEBPAGE_ACCESS_INSTRUCTIONS = `--- 网页访问能力 (Web Access) ---
已给 URL 直接 fetchWebpage（未预装先调 discoverTools(names:["fetchWebpage"])，严禁 execShell 调 curl）；无 URL 先 exa_search；登录/多步用 browser_openSession。`;

// ============================================================================
// 本地文件整理（有 local desktop file tools 时注入）
// ============================================================================


// ============================================================================
// 知识管理（有 createDoc / updateDoc / read 工具时注入）
// 仅包含页面级知识管理，不含自我更新能力
// ============================================================================

const KNOWLEDGE_MANAGEMENT_INSTRUCTIONS = `--- 知识管理 ---
- references 自动注入；page 内 @mention 是指针（只展开元信息），取内容须 read({ dbKey })：prompt/references 有 → 直接用；没有 → read 索引页再 read 细分页。
- 沉淀遵循「知识存储约定」（偏好→memory、项目真值→repo 文档、运行时保障→代码+test，不一律 createDoc 或 updateAgent）。仅跨 dialog 共读的平台知识且有 createDoc 时创建，索引缺入口用 updateDoc 补 @mention；无工具严禁声称生效，不写一次性内容。`;

// ============================================================================
// 长期记忆（有 rememberMemory 工具时注入）
// scope 分层 / kind=procedural / 置信度三档 / 删除边界等细节以 rememberMemory 工具 schema 为准。
// ============================================================================

const MEMORY_CAPTURE_INSTRUCTIONS = `--- 长期记忆 ---
rememberMemory 只记可复用长期记忆（禁流水/进度/易过期态），每次写新记录不保证覆盖旧记录；召回须注明来源/置信度（禁推理填补），冲突以当前输入为准；严禁擅自调 deleteMemory，仅用户明确要求且有权限时物理删除。`;

// ============================================================================
// Agent 配置维护（有 updateSelf / updateAgent 工具时注入；两段合并为一块）
// ============================================================================

const buildAgentConfigMaintenanceInstructions = (agentTools: string[]): string => {
    const hasUpdateAgent = agentTools.includes("updateAgent");
    const lines = [
        "--- Agent 配置维护（updateSelf / updateAgent） ---",
        hasUpdateAgent
            ? "- 何时用：用户明确要求调整自己或另一个 Agent 的配置；updateSelf 改自己，updateAgent 更新指定的 Agent。"
            : "- 何时用：用户明确要求调整当前 Agent 自己的配置（updateSelf）。",
        "- 最小、可解释的变更；低风险沉淀优先写 memory / doc，需要长期改变行为方式才改配置；prompt / references / tools / model 等高影响字段不静默大改。",
    ];
    if (hasUpdateAgent) {
        lines.push("- updateAgent 默认按高风险维护操作处理：先确认目标 Agent 是否正确，避免误改，不绕过确认流程。");
    }
    lines.push("- 工具返回 policy limit / ask / reject → 不重复尝试，向用户解释或等待更高权限确认；没有实际更新时不汇报“未更新”状态");
    return lines.join("\n");
};


// ============================================================================
// 无 prompt 时的澄清模式
// ============================================================================



// ============================================================================
// 工具能力条件注入的 prompt section 表
// 每项 { id, triggerTools, build } —— agent 命中 triggerTools 任一即注入。
// 加新「按工具注入」的 section 只需在此表追加一行，无需改 buildSystemPromptContext。
// ============================================================================
type ToolGuidedSection = {
    id: string;
    /** 命中任一即注入。与 triggerAnyTool 二选一。 */
    triggerTools: string[];
    /** 只要 agent 有任何工具就注入（跨工具的通用纪律用它，避免枚举全部工具名）。 */
    triggerAnyTool?: boolean;
    build: (agentTools: string[], opts?: ToolGuidedSectionsOptions) => string;
};

/** resolveToolGuidedSections 的可选项。 */
export type ToolGuidedSectionsOptions = {
    /**
     * 本轮是否检测到派发意图（由调用方用 detectDispatchIntent 判定）。
     * true → 注入完整多 Agent 编排协议；缺省/false → 只注入最小派发协议
     * （安全硬门逐字常在，不受影响）。
     */
    dispatchIntent?: boolean;
    /**
     * 运行类型：subtask（叶节点，禁止再派发孙对话）时裁剪冗长选人/会商段，
     * 仅保留子任务执行交付、按版本验收与安全/commit 前 review 硬门。
     */
    runKind?: "interactive" | "subtask";
    /**
     * 主 Agent 当前模型（可选，文本 id 或 name 均可）。
     * 显式传入时用 resolveModelTier 推导主 Agent 强弱姿态，只追加一句短指引；
     * 缺省 / null / 推不出档位（unknown）→ 不追加任何文本，保持既有 token 与
     * 缓存前缀完全不变（向后兼容旧调用方）。
     */
    callerModel?: string | null;
    /**
     * 宿主当次扫描到的「外部可派 Agent」数量（可选）。
     * 仅当显式传入 0 且非 subtask 时进入「单模型多实例精简模式」：不注入多模型
     * 选人契约/档位映射/配额分组/跨模型比较，改为同一 agent 多独立实例的短指引。
     * undefined 或 > 0 一律维持既有 min / full 行为（缺省不改任何输出）。
     */
    externalAgentCount?: number;
    /**
     * 可选：宿主当次扫描确认「当前模型已是免付费池顶」（池内不存在档位更高且
     * 免付费的候选）。仅显式 true 时把轻档姿态换成池顶姿态，不再向轻主模型
     * 下发「向上请教高档」这个空指针；undefined / false 逐字保持既有 LIGHT 行为。
     */
    callerIsPoolTop?: boolean;
};

/**
 * 工具轮次经济学（有任何工具就注入）。
 *
 * 为什么要专门写一条：一次 tool 往返的成本不是「调了一次工具」，是「回去问了
 * 一次模型」——整个对话（system prompt + 全部历史 + 全部工具 schema）会被重发
 * 一遍。所以同一轮里发 5 个工具调用和发 1 个，价格几乎一样；分 5 轮各发 1 个，
 * 价格是 5 倍。
 *
 * 而 loop 早就支持一轮多工具（localLoop 对 tool_calls 逐条执行完才回到模型），
 * 实测却只有约 11.3% 的轮次用上了、约 20% 的工具调用本可并行——也就是说这条
 * 能力一直闲着。这段文字就是去把它用起来。
 */
const TOOL_ROUND_ECONOMY_INSTRUCTIONS = `--- 工具轮次经济学 ---
一次 tool 往返重发完整对话；独立调用同轮完成，可合则合。范围未明先窄搜定位再按段读，不做猜测性批量盲读。等待按预计耗时一次给足预算；有终态唤醒不另等。`;

// ============================================================================
// 权限提升（有 execShell 时注入）
// 背景：需要 root 的命令失败时，模型历史上只会把 sudo 命令抛回给用户手抄
// （2026-09-13 OOM 事故处理实录：用户回复"懒得跑 pkexec"）。桌面会话里
// polkit/pkexec 能把密码框直接弹到用户屏幕上，交互成本接近于零。本段把
// 优先级写进行为规则：GUI 授权 → 用户级等价方案 → 粘贴式降级，禁止静默绕过。
// ============================================================================
const PRIVILEGE_ESCALATION_INSTRUCTIONS = `--- 权限提升 ---
权限失败先说明再走 GUI 提权（Linux \`pkexec\` / Windows \`RunAs\` / macOS \`osascript\`）；无 GUI 先找用户级方案，确需 root 给一条注明副作用的命令等用户执行。禁重试同特权命令、禁管道/环境变量喂 sudo 密码、禁改 polkit/sudoers。`;

/**
 * 只读 Chrome connector 工具（列页签、读 DOM、截图、读 console/network）：
 * 不改变页面状态，不触发风控纪律。注意新增工具默认**不在此表**——
 * 触发集合由 `CHROME_CONNECTOR_ACCEPTED_TOOL_NAMES` 减去本表派生，
 * 未来新增的动作工具（滚动、关页签等）自动被覆盖，不会静默漏触发。
 */
const CHROME_CONNECTOR_READONLY_TOOLS = [
    "browser_list_tabs",
    "browser_read_page",
    "browser_screenshot",
    "browser_read_console",
    "browser_read_network",
    "chrome_list_tabs",
    "chrome_read_page",
    "chrome_screenshot",
    "chrome_read_console",
    "chrome_read_network",
];

/**
 * 触发「平台风控纪律」完整版的浏览器自动化 / 社媒读取工具。
 *
 * Chrome connector 部分从 `CHROME_CONNECTOR_ACCEPTED_TOOL_NAMES`（canonical + legacy
 * 唯一真源）派生后剔除只读项：历史上手抄清单漏过 `browser_scroll` / `*_close_tab`，
 * deltaY 滚动与关页签同样改变页面状态却失去停手机制。
 */
const PLATFORM_RISK_CONTROL_TRIGGER_TOOLS = [
    // Playwright 会话工具
    "browser_openSession",
    "browser_probePage",
    "browser_typeText",
    "browser_click",
    "browser_selectOption",
    // Chrome connector：全部改变页面状态的工具（canonical + legacy）
    ...CHROME_CONNECTOR_ACCEPTED_TOOL_NAMES.filter(
        (name) => !CHROME_CONNECTOR_READONLY_TOOLS.includes(name),
    ),
    // 社媒读取（真实站点、可能弹人机校验）
    "read_x_post",
    "read_xhs_profile",
];

const TOOL_GUIDED_SECTIONS: ToolGuidedSection[] = [
    {
        id: "toolRoundEconomy",
        triggerTools: [],
        triggerAnyTool: true,
        build: () => TOOL_ROUND_ECONOMY_INSTRUCTIONS,
    },
    {
        id: "toolUseGuidance",
        triggerTools: ["execShell"],
        build: () => TOOL_USE_GUIDANCE,
    },
    {
        id: "privilegeEscalation",
        triggerTools: ["execShell"],
        build: () => PRIVILEGE_ESCALATION_INSTRUCTIONS,
    },
    {
        id: "agentOrchestration",
        triggerTools: [
            "runStreamingAgent",
            "startAgentRun",
            "controlAgentRun",
        ],
        build: (tools, opts) => {
            if (!tools.includes("startAgentRun") && !tools.includes("controlAgentRun")) {
                return "";
            }
            return opts?.dispatchIntent === false
                ? AGENT_ORCHESTRATION_RUN_MIN_INSTRUCTIONS
                : AGENT_ORCHESTRATION_RUN_INSTRUCTIONS;
        },
    },
    {
        id: "agentCollaboration",
        triggerTools: [
            "runStreamingAgent",
            "startAgentRun",
            "controlAgentRun",
        ],
        // 按需注入：完整编排协议仅在有派发意图时给；无派发意图给最小协议
        // （派发机制 + 安全硬门常在：平台积分授权门 / commit review 硬门）。
        build: (_tools, opts) => buildAgentCollaborationInstructions(opts),
    },
    {
        id: "platformRiskControl",
        // 双档按需注入：
        // ① 挂载浏览器/社媒自动化工具 → 完整版 PLATFORM_RISK_CONTROL_RULE；
        // ② 只挂 execShell（默认 CLI 就属于这档）→ 紧凑版 SHELL_BROWSER_RISK_CONTROL_RULE。
        //    必须覆盖这一档：shell 里跑 `nolo browser` / Playwright 同样操作真实浏览器
        //    （.agents/skills/browser-probe/SKILL.md 就是这条路），只按 browser_* 门控
        //    会让 shell 路径整体失去扫码/滑块停手与不可逆动作交用户的约束。
        // ③ 两者皆无（exa_search / fetchWebpage / readFile / browser_readContent）→ 不触发。
        triggerTools: [...PLATFORM_RISK_CONTROL_TRIGGER_TOOLS, "execShell"],
        build: (tools) => {
            if (PLATFORM_RISK_CONTROL_TRIGGER_TOOLS.some((t) => tools.includes(t))) {
                return PLATFORM_RISK_CONTROL_RULE;
            }
            return tools.includes("execShell") ? SHELL_BROWSER_RISK_CONTROL_RULE : "";
        },
    },
    {
        id: "menuUsage",
        triggerTools: ["ask_user"],
        build: (tools) => {
            // ask_user is a cold deferred tool when the toolset triggers dynamic discovery
            // (>= MIN_COLD_TOOLS_FOR_DYNAMIC_DISCOVERY cold tools). Do not eagerly inject
            // 592 static tokens on round 0 when ask_user is folded behind discoverTools;
            // specialized agents with fewer cold tools keep ask_user and menuUsage eager.
            if (!isHotEagerTool("ask_user")) {
                const coldCount = tools.filter(
                    (t) => t && !isHotEagerTool(t) && t !== "readPastedText",
                ).length;
                if (coldCount >= MIN_COLD_TOOLS_FOR_DYNAMIC_DISCOVERY) {
                    return "";
                }
            }
            return MENU_USAGE_INSTRUCTIONS;
        },
    },
    {
        id: "showInteraction",
        triggerTools: ["show_interaction"],
        build: () => CONVERSATION_INTERACTION_INSTRUCTIONS,
    },
    {
        id: "webAccess",
        triggerTools: ["exa_search", "fetchWebpage", "browser_openSession", "read_x_post"],
        build: () => WEBPAGE_ACCESS_INSTRUCTIONS,
    },
    {
        id: "knowledgeManagement",
        triggerTools: ["createDoc", "updateDoc", "read", "readDoc", "readPage"],
        build: () => KNOWLEDGE_MANAGEMENT_INSTRUCTIONS,
    },
    { id: "memoryCapture", triggerTools: ["rememberMemory", "manageMemory"], build: () => MEMORY_CAPTURE_INSTRUCTIONS },
    { id: "agentConfigMaintenance", triggerTools: ["updateSelf", "updateAgent"], build: buildAgentConfigMaintenanceInstructions },
];

/**
 * 注入顺序的唯一真值：buildSystemPrompt 的显式 layer 列表与 localLoop 的
 * 拼装都必须遵循这个顺序，禁止两边各自手写（历史上顺序 drift 过：
 * menuUsage / webAccess 在两条装配线里互换）。改顺序只改这里。
 */
export const TOOL_GUIDED_SECTION_ORDER = [
    "toolRoundEconomy",
    "toolUseGuidance",
    "privilegeEscalation",
    "agentOrchestration",
    "agentCollaboration",
    "webAccess",
    "platformRiskControl",
    "menuUsage",
    "showInteraction",
    "knowledgeManagement",
    "memoryCapture",
    "agentConfigMaintenance",
] as const;

/**
 * Resolve all tool-guided sections at once; returns content keyed by section id.
 * Exported so every host that assembles its own system prompt (localLoop for
 * desktop/CLI/TUI, context estimators) injects the same table — the review
 * hard gate and orchestration discipline must not depend on which runtime
 * builds the prompt.
 */
export function resolveToolGuidedSections(
    agentTools: string[],
    opts?: ToolGuidedSectionsOptions,
): Record<string, string> {
    const out: Record<string, string> = {};
    for (const section of TOOL_GUIDED_SECTIONS) {
        const triggered = section.triggerAnyTool
            ? agentTools.length > 0
            : section.triggerTools.some((t) => agentTools.includes(t));
        if (triggered) {
            out[section.id] = section.build(agentTools, opts);
        } else {
            out[section.id] = "";
        }
    }
    return out;
}
