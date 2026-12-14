1:# CLI Provider 参考
2:
3:CLI provider 抽象层的实现参考。该 provider 抽象位于 [`cliExecutor.ts`] 附近，负责将单轮任务委托给外部 CLI agent。每个 provider 都有稳定的命令调用模式。

## 支持的 Provider

| Provider   | CLI 命令                |
|------------|----------------------|
| `copilot`  | `copilot --acp` / `gh copilot` |
| `gemini`   | `gemini --experimental-acp` / `gemini -p` |
| `codex`    | `codex app-server` / `codex exec` |
| `claude`   | `claude -p --input-format stream-json --output-format stream-json` / `claude -p` |
| `agy`      | `agy acp` / `agy --print` |
| `qoder`    | `qoder acp` / `qoder -p` |
| `opencode` | `opencode acp` / `opencode run --format json` |
| `grok`     | `grok agent stdio` / `grok -p --output-format json` |
| `kimi`     | `kimi acp` / `kimi -p --output-format stream-json` |

### AGY (Google Antigravity CLI)

agy 有两条互不替代的通道：

| 通道 | 实现 | 用途 |
|------|------|------|
| `agy --print`（一次性） | `cliExecutor.ts` 的 `executeAgy` / `executeAgyStreaming` | subagent、后台单轮委托 |
| `agy acp`（常驻多轮） | `executors/agyAcpClient.ts` | 主 Agent 交互会话（`cliSessionId` 那条路径） |

**命令调用（一次性）：**

```bash
agy \
  --add-dir "$PWD" \
  --print "$PROMPT" \
  --print-timeout 600s \
  --dangerously-skip-permissions
```

`--print`（简写别名：`-p`）以非交互式打印模式运行单个 prompt；默认打印超时为 5 分钟。`--dangerously-skip-permissions` 自动批准工具权限请求，适用于无人值守运行。

**模型选择（2026-12-04 采集：本机 agy 1.5.23 + 当前登录账号）：**

```bash
agy models   # 列出当前账号可用模型
```

采集到的输出（**只代表采集时的那个账号与版本**，换账号/升级后可能变）：

```
gemini-4-neon-high            Gemini 4 Neon (High)
gemini-4-neon-xhigh           Gemini 4 Neon (XHigh)
gemini-4-neon-medium          Gemini 4 Neon (Medium)
gemini-4-neon-low             Gemini 4 Neon (Low)
gemini-4-carbon-medium        Gemini 4 Carbon (Medium)
gemini-4-carbon-high          Gemini 4 Carbon (High)
gemini-4-carbon-low           Gemini 4 Carbon (Low)
gemini-4-hydrogen-high        Gemini 4 Hydrogen (High)
gemini-4-hydrogen-xhigh       Gemini 4 Hydrogen (XHigh)
gemini-4-hydrogen-medium      Gemini 4 Hydrogen (Medium)
gemini-4-hydrogen-low         Gemini 4 Hydrogen (Low)
gemini-pro-orchestrator-neon  Orchestrator (Neon)
gemini-pro-orchestrator       Orchestrator (Carbon)
gemini-pro-orchestrator-argon Orchestrator (Argon)
claude-opus-5-5-low           Claude Opus 5.5 (Low)
claude-opus-5-5-medium        Claude Opus 5.5 (Medium)
claude-opus-5-5-high          Claude Opus 5.5 (High)
claude-sonnet-5-5-low         Claude Sonnet 5.5 (Low)
claude-sonnet-5-5-medium      Claude Sonnet 5.5 (Medium)
claude-sonnet-5-5-high        Claude Sonnet 5.5 (High)
```

Nolo **会**转发模型：agent 记录里有 `model` 时，`cliExecutor.ts` 的 agy 分支会追加
`--model <id>`（同段还转发 `--effort`，取值 `low|medium|high|xhigh|max`）。

档位：列表里的 id 大多自带推理档后缀（`-low`/`-medium`/`-high`/`-xhigh`），档位是模型身份的一部分。
nolo 的默认档解析不会给这类模型再叠加 `reasoning_effort`（见 `defaultReasoningEffort.ts` 的
`hasReasoningEffortSuffix`）；也只有 agent 记录里显式设了 `reasoning_effort` 时才额外转发
`agy --effort`（两条同时出现时 agy 以哪个为准未实测）。另一层原因：agy 没有在
`modelReasoningCapability.ts` 登记 reasoning 能力，派发侧「按难度定档」对 agy 一律返回 `undefined`。

取值口径（别把推断当结论）：

- 想指定某个模型，请用 `agy models` 列出的**原始串**（带档位后缀那种）。
- 列表外的串**不保证生效**：实测把 `gemini-3.8-flash`（不带 `-medium`）传进去时 agy 仍会跑完
  并返回结果，但无法确认它实际用了哪个模型——也没有证据表明该值被拒。因此无法确认时，
  以 `agy models` 的输出为准，不要把「能跑通」当成「按你指定的模型跑」。

**ACP（主 Agent 常驻多轮，`executors/agyAcpClient.ts`）：**

```bash
agy acp        # stdio 上的 ACP server（NDJSON JSON-RPC 2.0）
agy acp --help # 列出 --add-dir / --app-data-dir / --gemini-dir / --sandbox / --login 等
```

握手与回合（实测 agy 1.5.21 返回 `agentInfo.name = "Antigravity ACP Server"`、`protocolVersion: 1`）：

```text
initialize {protocolVersion:1, clientCapabilities:{fs:{readTextFile,writeTextFile}, terminal:true}}
  → {protocolVersion, agentCapabilities:{loadSession,…}, authMethods:[…]}
session/new {cwd, mcpServers: []}
  → {sessionId, configOptions:[{id:"model", category:"model", currentValue, options:[{value,name}]}]}
session/set_config_option {sessionId, configId:"model", value:"claude-sonnet-4-6"}
session/prompt {sessionId, prompt:[{type:"text", text}]}
  ← session/update 通知（sessionUpdate: agent_message_chunk / agent_thought_chunk / tool_call / tool_call_update / plan）
  → {stopReason:"end_turn", usage:{inputTokens, outputTokens, totalTokens}}
```

要点：

- **动态模型列表**：模型 id 不再硬编码，来自 `session/new`（或 `set_config_option` 回包）里的
  `configOptions`。请求的模型不在列表里时只告警、不改当前模型（不假装切换成功）。
- **多轮上下文**：同一 `sessionId` 由 agy 进程自己持有，不再每轮重放 transcript。因此主 Agent
  的会话默认走 ACP，`cliSessionId` 仍然是对外标识。
- **图片与非图片资源输入（原生多模态优先）**：
  - 图片：当 ACP 服务端在 `initialize` 中声明 `agentCapabilities.promptCapabilities.image === true`（`agy 1.5.30+` 与 `gemini --experimental-acp` 均原生支持）时，客户端在 `session/prompt` 中直传 `{ type: "image", data, mimeType, uri? }` 内容块（`executors/agyAcpImages.ts`），免去落盘临时目录与额外 `read_file` 往返；仅当服务端未声明原生图片能力或输入为不可直读的远程 HTTP URL 时，才退回本地文件路径引用并附带 warning。
  - 非图片资源（`executors/agyAcpResources.ts`）：支持本地文件、`file://`、`http(s)://` 与 `data:` URI；当服务端声明 `promptCapabilities.embeddedContext === true` 且为较小 UTF-8 文本/代码/Markdown/JSON（默认 `<= 256 KiB`）或带内联 `text` 时，发出标准 `{ type: "resource", resource: { uri, mimeType, text } }`；其余二进制附件（`.pdf`/音视频）、大文件或远程 URL 发出 `{ type: "resource_link", uri, name, mimeType? }`（不可解析或禁用时退回文本引用）。
- **思考链、计划、有界工具输出与便宜模型路由**：
  - 客户端实时收集 `agent_thought_chunk`（汇入 `AgentRuntimeResult.reasoning_content`）、`tool_call`/`tool_call_update`（`executors/agyAcpToolEvents.ts`，附带有界 `rawInput` 与经 base64 脱敏/截断的 `rawOutput` 汇入 `toolTrace` / `toolCallCount`）以及 `sessionUpdate: "plan"`（映射为 `updatePlan` 进度事件与 `acpPlan`）。
  - `pickCheapestAcpModel` 适配 `agy 1.5.30` 动态模型列表：将 `neon` / `orchestrator` / `opus` / `ultra` / `pro` 归为高价旗舰（避免 `gemini-pro-orchestrator-argon` 误命中便宜档），优先选择 `flash`/`lite`/`mini`/`haiku`/`luna` 与 `hydrogen`（次之 `sonnet`），并优先 `-low` 推理档。
- **CLI 配额冷却（`cli:<provider>`）**：`agentAvailabilityShared.ts` 为 `apiSource === "cli"`（及缺失 `apiSource` 的存量 `cliProvider` 记录）派生共享冷却键 `cli:<provider>` / `cli:<provider>@<owner>`（不附加模型族后缀，确保同一订阅下所有同 CLI agent 共享冷却）；`cliProviderTransport.ts` 在配额/限流报错时落盘冷却并在后续成功回合自动清除。
- **进程回收与 `session/load` 持久化无损恢复**：只有在**没有在途 turn** 时才开始计空闲；`runTurn` 一开始就清掉 idle
  timer，turn 收尾时在统一 `finally` 里重新计时——**成功、失败、超时、取消四条路径都算**。会话拿到 `acpSessionId` 后落盘到 `${NOLO_HOME}/cache/acp-sessions.json`（`executors/acpSessionStore.ts`，可通过 `NOLO_ACP_SESSION_STORE_PATH=off` 关闭），空闲回收或 TUI/CLI 重启续聊时，若服务端支持 `loadSession`，优先调用 `session/load` 原生无损接回会话（无需重放历史）；仅当服务端会话已过期/不支持时才退回 `session/new` 并拼入对话历史与**历史工具执行摘要**作为前导重建。
- **思考链、计划与工具轨迹汇总**：客户端实时收集 `agent_thought_chunk`（汇入 `AgentRuntimeResult.reasoning_content`）、`tool_call`/`tool_call_update`（汇入 `toolTrace` / `toolCallCount`）以及 `sessionUpdate: "plan"`（映射为 `updatePlan` 进度事件与 `acpPlan`）。
- **异常退出**：在途请求全部失败（错误里带 exit code/signal 与 stderr 尾部），监听器与 timer
  清理干净；下一次 turn 自动重建。
- **取消（精确口径）**：`AbortSignal` → 发 `session/cancel` 通知；**agent 在 800ms 内确认取消**
  时保留进程（会话不销毁，下一轮无需历史重放），**只有宽限期内不确认**才终止进程组。两种情况
  都抛 `AbortError`，且被取消的 turn 不写入历史。握手窗口（spawn/initialize/session/new）内的
  abort 同样生效（在 `ensureReady` 之后与竞速结束后各判一次）。
- **回调映射（工具围栏 / 交互审批 / fs / terminal，`executors/agyAcpPermission.ts`）**：
  - **工具白黑名单围栏（最高优先）**：Agent 配置声明的 `blockedToolNames` / `disabledTools` / `allowedToolNames`（以及 `textOnly` 模式的 `disallowAllTools: true`）同时约束 `session/request_permission`、`fs/read_text_file`、`fs/write_text_file` 与 `terminal/create`，即使 `yolo: true` 也不会越界放行。
  - **交互式审批桥接（Action Gate）**：当 `yolo === false`（如 `NOLO_AGY_ACP_YOLO=0` 或 Agent `yolo: false`）或设置 `NOLO_AGY_ACP_INTERACTIVE_APPROVAL=1` 且宿主提供 `onActionGate` / `confirmDestructiveAction` 时，`session/request_permission` 挂起看门狗保活心跳并弹窗由用户选择「允许一次（`allow_once`）/ 本次会话信任（`allow_always`）/ 拒绝（`reject`）」；无交互宿主时保持严格 fail-closed 拒绝，绝不回落自动批准。
  - `fs/read_text_file` / `fs/write_text_file`：以 `cwd` 与 `addDirs` 的 **realpath** 真身判定沙箱边界——指向沙箱外的符号链接与悬空符号链接一律拒绝。
  - `terminal/create`：受工具围栏与 `yolo !== false` 双重约束，启动 `cwd` 真身必须落在沙箱根集合内。
- **开关与回滚口**：
  - `NOLO_AGY_ACP=0|false|off`：让 `agy` 会话退回单轮 `--print` + transcript 重放路径。
  - `NOLO_GEMINI_ACP=0|false|off`：让官方 `gemini` CLI 退回单轮 `gemini -p --output-format stream-json`（若本机旧版 `gemini` 不识别 `--experimental-acp`，握手期也会自动降级回 `-p`）。
  - `NOLO_OPENCODE_ACP=0|false|off` / `NOLO_KIMI_ACP=0|false|off` / `NOLO_COPILOT_ACP=0|false|off` / `NOLO_QODER_ACP=0|false|off` / `NOLO_GROK_ACP=0|false|off`：分别控制对应 ACP provider 退回单轮 CLI；握手期检测到旧版 CLI 不支持 ACP flag/子命令时通过 `isUnsupportedProviderAcpError` 自动透明降级。
  - `NOLO_CLAUDE_STREAM_JSON=0|false|off`：让 `claude` 退回单轮 `claude -p`（`executors/claudeStreamJsonClient.ts` 对齐常驻多轮、`--resume`、工具/思考流、`/mcp`、`--add-dir`、交互式审批与文件/图片块；旧版不支持对应 flag 时通过 `isUnsupportedClaudeStreamJsonError` 自动降级）。
  - `NOLO_CODEX_APP_SERVER=0|false|off`：让 `codex` 退回单轮 `codex exec`（`executors/codexAppServerClient.ts` 通过 `codex app-server` JSON-RPC 2.0 对齐常驻多轮、`thread/resume`、`turn/plan/updated`、`skills/extraRoots/set`、MCP、交互审批与图片/资源块；不支持 `app-server` 时通过 `isUnsupportedCodexAppServerError` 自动降级）。
  - `NOLO_AGY_ACP_PROCESS_PER_SESSION=0|false|off`：关闭默认开启的 `--process-per-session` 多会话隔离 worker 模式，退回单进程单槽模式。
  - `NOLO_AGY_ACP_AUTO_MCP=0|false|off`：关闭自动向 ACP / `claude` / `codex` 常驻会话注入 Nolo Outbound `/mcp` 平台工具面。
- **隔离并发与自动 Nolo `/mcp` 挂载（`agy 1.5.25+`）**：默认启用 `--process-per-session` 与 `agyAcpSharedDaemon` 多路复用（新建会话 ~14ms），允许并发多会话并安全挂载 HTTP MCP server。当宿主具备有效 `serverUrl` 与用户级 Bearer 凭证（自动排除不兼容 `/mcp` 的 `nmk_*` 机器密钥）时，`resolveAgyAcpMcpServers` 自动注入 `{ type: "http", name: "nolo", url: "<serverUrl>/mcp" }`，使 ACP 内的 Gemini 原生具备表格、Space、Memory、App 与子代理编排能力；同时仍支持通过 `NOLO_AGY_ACP_MCP_SERVERS` 或显式 `mcpServers` 覆盖/扩展。
- **Agent 专属 Skill 物化挂载与 `textOnly` 轻任务路由**：
  - 启动 ACP / `claude stream-json` / `codex app-server` 常驻会话前，`acpSkillMaterializer.ts` 将 Agent 启用的内置技能按内容哈希物化到 `${NOLO_HOME}/cache/acp-skills/<agent>-<hash>/.agents/skills/<slug>/SKILL.md` 并通过 `--add-dir` / `--include-directories` / `skills/extraRoots/set` 挂载（不覆盖工作区同名本地技能）。
  - 请求 `ctx.textOnly === true`（自动压缩摘要等纯文本轻任务）时，`cliProviderTransport.ts` 按「本地直连 OpenAI-compatible API → 零工具硬围栏一次性 ACP 会话 → Nolo 平台代理轻模型」顺序自动路由，无需因切到 ACP Agent 而丧失自动上下文压缩能力。
- **四端复用与预热（全 9 个 CLI Provider 覆盖）**：
  - **7 个 ACP provider**（`agy`, `gemini`, `opencode`, `kimi`, `copilot`, `qoder`, `grok`）走 `agyAcpClient` / `agyAcpSharedDaemon`；**`claude`** 走 `claudeStreamJsonClient`；**`codex`** 走 `codexAppServerClient`。
  - TUI（`cliProviderTransport.ts`）对全部 9 个 CLI provider 默认复用常驻双向会话（支持后台预热、首轮 `adopt*Session` 迁移、跨重启 `tryResume*Session` 恢复、增量发消息、高档 `/mcp` 经济纪律注入，以及 `onReasoningDelta`/`onToolEvent`/`updatePlan`/`onActionGate` 透传）。
  - Web/Desktop（`/api/cli/chat`）对全部 9 个 CLI provider 支持 `dialogId` 常驻会话、技能目录挂载、自动挂载已认证用户的 Nolo `/mcp` 与 `thought`/`toolEvent`/`actionGate` SSE 帧。
  - RN/远程 Web 经 Machine Connector WS（`machineWsRunDispatch.ts`）路由到用户本机常驻双向会话（`executeAgyAcp` / `executeClaudeStreamJson` / `executeCodexAppServer` 及其 `OneShot` 通道）并实时回传 `agent.run.delta` 与交互审批门。

**认证（实测，注意环境差异）**：`initialize` 不需要登录。未登录环境下 `session/new` 返回
`-32000 Authentication required`；另有环境（本机已有凭据）`session/new` 直接成功——两种都实测过。
客户端会把 `Authentication required`（握手期**与** `session/prompt` 期）翻译成可操作提示
（`agy acp --login` 交互登录一次），不会静默挂起。`authenticate` 的 `oauth-personal`
是交互式浏览器流程，客户端不替用户自动触发。


**超时行为：**
`--print-timeout` 控制 agy 等待会话完全空闲的时间。日志中出现 `Print mode: timed out ...` 表示 agy 在会话仍处于活跃状态时达到了截止时间。常见失败：`PlannerResponse without ModifiedResponse` —— agent 产生了 planner/tool 循环事件但从未发出最终的 modified response。这最常见于过长或过于宽泛的 prompt。

**提示规则：**

- 优先使用简短、范围明确的 prompt —— 每次调用只交付一个成果。
- 将长流程拆分为独立运行：定位文件、实施窄范围变更、验证并报告。
- 包含明确的停止条件："一旦满足成功条件就停止并报告。不要继续开放式探索。"
- 避免让 agy 解释自身标志的元提示/调试提示 —— 它可能会回答那些问题而不是执行所请求的工作。
- 如果 agy 因 planner 循环日志而超时，先缩短 prompt 并去掉开放式探索，然后再切换 provider。

**诊断：**

传递 `--log-file /tmp/agy-run.log` 以捕获诊断信息。有用的日志模式：

- `OAuth: authenticated successfully as ...` —— 通过本地密钥链的静默认证成功。
- `You are not logged into Antigravity` —— 可能在启动时、静默认证成功之前出现；除非之后没有成功消息，否则不要视为最终状态。
- `PlannerResponse without ModifiedResponse encountered` —— agent 正在运行 planner/tool 循环但未产生最终的 modified response；常见于打印模式下的长 prompt。
- `Print mode: timed out ...` —— agy 在会话变为空闲之前达到了 `--print-timeout`。
- `file://... is hidden: ignore uri` —— 隐藏的工作树路径（例如 `.worktrees/`）无法作为工作区文件夹添加；通常是警告，除非任务需要工作区索引。

**并发：**

观察到：本地 AGY/agy 安装同时只能运行一个稳定的委托会话。对于多个并发工作负载，请分散到不同的 agent/runtime 实例，或等待前一个会话在同一订阅上完成。CLI provider 层使用 `CliProviderQuotaError` + 快速重新调度，而非预检 `admission.maxConcurrent` 门控。

ACP 常驻会话把这条约束变成显式门（`agyAcpClient.ts`，语义仍是 `CliProviderQuotaError`，没有第二套并发语义）：

- 常驻 ACP 会话活跃期间，`agy --print`（subagent / 一次性委托）在 spawn 之前就抛
  `CliProviderQuotaError("agy", "… blocked: an agy ACP session is active …")`，上层照既有
  快速重调度逻辑走，**不会**静默卡在 spawn 上。
- 同一 `cliSessionId` 的多个 turn 在客户端内串行排队（ACP 一个会话同时只能跑一个 prompt）。
- 第二个不同的 ACP 会话（另一个对话/另一个 cliSessionId）请求进来时同样快速失败；
  占槽判定用显式状态（`starting | warm | closed`），**握手窗口内也算占用**，不是只看「已 warm」。
- 关闭 cli 会话（`closeCliSession`）会连带终止其 ACP 子进程；**先终止、后摘注册表**，终止中
  （`terminating`，含进程组升级 kill）仍算占槽，所以正常的升级 kill 流程里不会出现「槽已判空、
  旧 agy 还没退」的窗口。`closeCliSession` 本身不阻塞调用方，终止失败只记 warning。
  **残留窗口（已知局限）**：终止有 12s 硬上限，`terminateCliProcessGroupEscalating` 在 10s 内
  未确认进程组退出时只 warn、永不 resolve；上限到期后 `terminating` 清零、槽被释放，而旧进程可能
  仍未退出——这段极窄窗口内不排除新旧 agy 并存。
- 注册表关闭后的会话**不可复生**：`closeAgyAcpSession` 先置 `retired` 再终止，终止窗口里排队的
  turn 以及之后任何 turn 都直接抛错（`... was closed; refusing to start a new agent process`），
  不会拉起一个不在注册表里、`liveSessionCount` 数不到的 agy 进程。
- 反向门：`agy --print`（含流式 `executeAgyStreaming`）启动前登记活跃计数、收尾统一释放；
  `--print` 在途时启动或重启 ACP 会话同样在 spawn 前抛 `CliProviderQuotaError("agy", "agy ACP blocked: an agy --print run is active ...")`。

### OpenCode CLI

**命令调用：**

```bash
opencode run --format json --dir "$PWD" --dangerously-skip-permissions [--model provider/model] [--variant <effort>] "prompt"
```

Nolo 解析生成的 JSONL 事件流，提取 `type:text` 事件作为 agent 响应。`opencode run` 不会启动 TUI，使其适合后台和机器绑定委托。

**提示规则：**

- OpenCode 尊重 `--model provider/model-id` 和 `--variant` 推理 effort 标志；Nolo 在设置时会转发 agent 记录的 `model` 和 `reasoningEffort` 字段。
- 对于无人值守运行，始终传递 `--dangerously-skip-permissions`，否则 OpenCode 可能会暂停等待交互式权限批准。
- 保持 prompt 范围狭窄并包含明确的停止条件。OpenCode `run` 模式是 agentic（具有代理能力）的 —— 开放式的 prompt 可能导致其继续探索。
- 不要依赖跨运行的会话隔离；每次 `opencode run` 都会创建一个新的本地 OpenCode 会话。使用 Nolo 的 dialog/subjectRefs 来关联相关运行。

### Grok CLI

**命令调用：**

```bash
grok -p "prompt" --cwd "$PWD" --output-format json --yolo [--model <id>] [--effort <level>]
```

**模型 ID（本机 `grok models` 为准）：**

| `model` 字段 | 说明 |
|-------------|------|
| `grok-composer-2.5-fast` | CLI 默认（Composer 2.5 Fast） |
| `grok-build` | Build / 编码向 |

Codex/Oh My Pi 里可能显示 `xai-oauth/grok-composer-2.5-fast`，那是 harness 路由名；Nolo agent 的 `model` 写 **`grok-composer-2.5-fast`**（不要带 `xai-oauth/` 前缀）。

Nolo 解析生成的 JSON 对象，提取 `text` 字段作为 agent 响应。`grok -p` 不会启动 TUI，使其适合后台和机器绑定委托。

**提示规则：**

- Grok 尊重 `-m/--model` 和 `--effort` 推理 effort 标志；Nolo 在设置时会转发 agent 记录的 `model` 和 `reasoning_effort` 字段。
- 对于无人值守运行，始终传递 `--yolo`，否则 Grok 可能会暂停等待交互式权限批准。
- 保持 prompt 范围狭窄并包含明确的停止条件。Grok 无头模式是 agentic（具有代理能力）的 —— 开放式的 prompt 可能导致其继续探索。
- 每次 `grok -p` 调用都会创建一个新的本地 Grok 会话。使用 Nolo 的 dialog/subjectRefs 来关联相关运行。



### Kimi Code CLI

**命令调用：**

```bash
kimi -p "prompt" --output-format stream-json [--model <id>]
```

Nolo 解析 `stream-json` 事件流并提取 assistant 文本。`kimi -p` 为非交互 prompt 模式；勿与 `--yolo`/`--auto` 同用（与 `--prompt` 互斥）。

**提示规则：**

- 保持 prompt 范围明确；配额/限流会映射为 `CliProviderQuotaError` 并触发快速重调度。
- 机器绑定需 connector 上报 `kimi-cli` capability（`kimi --version` 探测）。

### 流式契约

某些 CLI provider 提供稳定的增量 stdout 契约，其他则没有。对于没有稳定增量契约的 provider，流式 API 将降级为交付最终的缓冲文本块，而非逐 token 的流式输出。Provider 抽象层必须透明地处理这两种模式。
