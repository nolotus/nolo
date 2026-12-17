import type { AgentRuntimeRequestedMode } from "../agentRuntimeLocal";
import type { TurnTokenUsage } from "../client/tokenUsage";
import type { CliUpdateInfo } from "../updateCommands";
import type { AttachedImage } from "./pasteImage";
import type { GitStatus } from "./gitStatus";
import type { PermissionGrants } from "../client/profileConfig";
import type { ActiveWorkingMode } from "../../agent-runtime/workingMode";

export type ThinkingDisplayMode = "show" | "hide";

export type TuiState = {
  // autoReviewTask 已移除：续跑状态机整体下线（2026-11-15）。
  agentKey: string;
  agentName: string;
  /** Resolved model id for the active agent (displayed right-aligned in the bottom status bar). */
  agentModel?: string;
  dialogId?: string;
  /**
   * TUI 会话身份（与 dialogId 不同）：本 TUI 进程启动时 mint 一次、跨轮稳定，
   * 通过 RunAgentTurnOptions.originSession 显式注入 owner-required 契约的
   * origin.sessionId / workspaceId。dialogId 会变（/new、续聊、picker 切换），
   * sessionId 始终代表「这个 TUI 会话」本身。缺省（测试构造的 partial state）
   * 时上游接线兜底「session-ephemeral」，契约不会收到 undefined。
   */
  sessionId?: string;
  /**
   * dialogLabel 是状态/窗口标题用的显示名（title 优先、回退 id）；
   * dialogTitle 只在服务端真的产出标题时才有值，供状态栏独立标题段使用
   * （无标题时该段不渲染）。
   */
  dialogTitle?: string;
  dialogKey?: string;
  dialogOwnerId?: string;
  dialogLabel: string;
  profileName: string;
  serverUrl: string;
  cliVersion?: string;
  /**
   * npm registry 异步检查结果：当前通道有新版本时非空，欢迎页据此提示
   * /update 升级。null / undefined 表示无更新或检查不可用（离线等），
   * 一律不打扰用户。
   */
  updateAvailable?: CliUpdateInfo;
  /**
   * Whether the welcome screen should print the unauthenticated guidance block.
   * Computed once at session start (createInitialTuiState) from the real auth
   * sources — platform token resolvable AND no local credentials — so the pure
   * renderWelcome path stays env-free and resize repaints don't re-probe the
   * credential dir. True only when BOTH platform login and local creds are
   * absent; a user with either already has a working path and isn't nagged.
   */
  showAuthGuidance?: boolean;
  /**
   * 用于解析 paste 行里的相对路径。workspace 启动时从 process.cwd() 取。
   * 保留在 state 里是为了让 handleTuiInput 这种纯函数也能做路径解析。
   */
  cwd: string;
  /**
   * `/cd` 切换前的旧目录（仅当发生过切换时存在）。`/cd -` 回退到该目录；
   * 回退成功后清空，避免再次 `/cd -` 反复横跳（语义：`-` 只回溯一步）。
   */
  prevCwd?: string;
  /**
   * 最近一次 `/cd` 切换产生的切换消息，作为 turn-scope 上下文注入 agent
   * 下一轮输入（agent 与用户同时知情）。被下一个真实 turn 消费后清除；
   * 若在 turn 运行中切换（busy 路径），该消息会一直保留到下一个 turn 被读取。
   */
  pendingCwdNotice?: string;
  /**
   * 后台进程任务（launchProcess / 超时 detach 的 execShell）终态通知队列，
   * 复用 pendingCwdNotice 的模式：进程 registry 的 onProcessTerminal 订阅者在
   * 任务进入终态（exited/failed/stopped）时把单行摘要 push 进来；下一个
   * 真实 turn 组装时作为 turn-scope context block 注入 agent（模型与用户
   * 同时知情），消费后整体清空。清空覆盖全部 turn 终态（成功/失败/取消/
   * 强制停止），与 pendingCwdNotice 的生命周期写法一致。turn 运行中到达的
   * 通知会一直累积到下一个 turn 被读取。
   */
  pendingProcessNotices?: string[];
  /**
   * 后台子 agent run 终态通知的 pending 承接：
   * 未取得成功落盘回执时保留；按 parentDialogId 隔离，在后续 turn 作为
   * turn-scope context block 注入。只有 saveTurn 成功才 settle；发送尝试、
   * dialogId 与退出码均不证明已落盘。
   */
  pendingChildRunNotices?: import("./runCompletionWatcher").AgentRunCompletionShape[];
  attachedDocs: string[];
  /**
   * Skill refs attached to the workspace via /skill attach.
   * Each entry is a dbKey (page-xxx) or a bare skill name resolved
   * against .agents/skills/<name>/SKILL.md.
   * Passed to buildSkillContextBlocks on every chat turn so the agent
   * sees the skill content in system context blocks.
   * /new clears these, same semantics as attachedDocs.
   */
  attachedSkills: string[];
  /**
   * 暂存 / paste 行解析到的图片附件。
   * 提交 chat 时会消费这些,转成 imageUrls 一起送出去。
   * /new 时清空,跟 attachedDocs 同语义。
   */
  attachedImages: AttachedImage[];
  /**
   * /transcribe 产出的 transcript 上下文块（formatTranscriptForModel 结果）。
   * 语义与 pendingCwdNotice 类似：挂在 state 上，下一条 chat 提交时 prepend
   * 进发给模型的 message 并清空。用户意图是「转写完我还要就着内容提问」，
   * 立即自成一个 turn 会打断节奏。
   */
  pendingTranscripts?: string[];
  /**
   * 聊天失败就地引导推荐的 /auth 命令（例如 `/auth claude`）。
   * 用户在 composer 空回车时触发执行；输入任何其他内容即清除。
   */
  suggestedAuthCommand?: string;
  runtimeMode: AgentRuntimeRequestedMode;
  /**
   * 显示在状态栏里的模式标签,默认等于 runtimeMode。
   * 可通过 NOLO_CLI_STATUS_MODE 覆盖,例如设置为 high。
   */
  modeLabel: string;
  /** Platform response language used by both the real turn and context estimate. */
  userLanguage?: string;
  gitStatus?: GitStatus;
  /**
   * Session-only reasoning display preference. This controls terminal chrome
   * only: reasoning generation, transport, persistence, and billing remain
   * unchanged when hidden.
   */
  thinkingDisplay: ThinkingDisplayMode;
  turnTokens?: TurnTokenUsage;
  /**
   * 本对话在**本次 TUI 会话内**累计消耗的平台积分（每轮 turnCredits 相加）。
   *
   * 为什么本地累加而不是读服务端 `dialog.totalCost`：后者是异步投影——CLI 本地
   * loop 先把 token 明细写在本地、随后才远端同步，服务端再据此累加 totalCost。
   * 每轮结束立刻去读，读到的往往是上一轮的数（甚至首轮读到 0 而整行不显示）。
   * 逐次调用的 cost 本来就在 usageRecords 里、CLI 手上就有，本地加即精确且无延迟。
   *
   * 只统计平台计费调用（billing_unit === "credits"）：自有 API / 订阅制（cli）
   * 不扣平台积分，不进这个口径。
   */
  sessionCredits?: number;
  /**
   * 续聊已有对话时，从服务端 `dialog.totalCost` 读到的历史累计，作为显示基数。
   * 与 sessionCredits 语义不相交：base = 本次会话之前烧掉的，sessionCredits =
   * 本次会话烧掉的，状态行显示两者之和。仅在 attach 对话时 seed 一次，
   * 之后不再被异步读取覆盖（否则会把本会话的量重复计一遍）。
   */
  dialogCreditsBase?: number;
  /**
   * 本轮 turn 进行中已确认的平台计费帧折算之和（逐帧实时累加）。
   * 数据源：llm-end 事件的 usage（仅 billing_unit === "credits" 的帧）。
   * 轮末与权威 turnCredits 结算时清零（accumulateSessionCredits 统一口径），
   * 避免同一次调用被 live 值与 sessionCredits 双计。非平台计费恒为 undefined。
   */
  liveTurnCredits?: number;
  /**
   * 本轮 turn 进行中流式生成的输出 token 估算增量（随流式单调增长）。
   * 轮内用于推进状态栏 chip 上下文占用展示，轮末拿到权威 turnTokens 后清零。
   */
  liveTurnEstimatedTokens?: number;
  /**
   * Measured estimate of built-in system+tools context (AGENTS.md, guidance,
   * skill index, tool schemas). Used by the status chip until provider usage
   * arrives in turnTokens.
   */
  estimatedContextTokens?: number;
  /**
   * 最近一次权威 input 产生时历史消息数组包含的 turn 数（快照点）。
   * 用于新 turn 开始时精准切出权威快照之后新增的 assistant/user 内容，
   * 配合 estimateMessagesTokens 准确并入上下文占用基线。
   */
  lastAuthorityTurnCount?: number;
  /** Resolved from agentName at init / agent-switch; fallback when turnTokens has no contextWindow. */
  contextWindow?: number;
  /**
   * 会话级记忆缓存——对话开始时加载一次，后续轮次复用。
   * /new 或切换对话时清空，下一轮重新加载。
   * null = 已加载但无记忆；undefined = 尚未加载。
   */
  cachedMemoryOverlay?: string | null;
  /**
   * 两个互相独立的授权桶（缺省 = 逐次询问，即 ask）：
   * - `local`：本机 run 的三类确认——破坏性 shell 命令、工作区外文件访问、
   *   写文件 confirm gate。批准一次即记住，本机同类确认不再询问。
   * - `remote`：远程来源（分享 / owner-required agent）在本机执行 shell 的
   *   per-call 确认与会话授权。批准一次即记住，不再逐条询问。
   * 两桶互不连带。持久位置：profile 的 `permissionGrants`，经
   * NOLO_PERMISSION_GRANTS（如 "local,remote"）在下次启动生效。
   * 撤销入口：`/auto local off`、`/auto remote off`、`/auto reset`（两桶清零）；
   * `/shell-revoke` 另会撤销本会话 grant 并清掉持久 remote 桶。
   * `/new`、切换对话都不清除。
   */
  permissionGrants?: PermissionGrants;
  /** Session-scoped zero-modal unattended execution charter (`/auto unattended [on|off]`). */
  unattendedMode?: boolean;
  /**
   * 当前激活的主动工作模式（`/grill` / `/plan` / `/boost` / `/goal` 或模型调用
   * `loadSkill` 进入工作模式时更新），用于状态栏紧凑模式胶囊与 `/goal off` / Esc 控制。
   */
  activeWorkingMode?: ActiveWorkingMode;
};

export type TuiAction =
  | {
      type: "chat";
      message: string;
      agentKey: string;
      runtimeMode: AgentRuntimeRequestedMode;
      continueDialogId?: string;
      /**
       * 行内或 /attach 命令解析到的图片绝对路径。
       * 这里只携带路径,workspace loop 会异步读成 data URL 后拼 imageUrls。
       * 失败(ENOENT/超过大小/不是图片)的会被丢弃,留在 message 里给用户文本。
       */
      imagePaths?: string[];
      /**
       * 扩展名命中但探测不可读的图片路径（macOS tccd 拦了 TemporaryItems
       * 截图临时目录是主场景）。router 用它们做剪贴板兜底——截图拖入时
       * 图像同时在系统剪贴板里，读位图数据不受路径沙盒影响。
       */
      unreadableImagePaths?: string[];
      /**
       * 消息里检测到的可读音视频文件路径（m4a/mp4 等）。与 imagePaths 同思路：
       * action 只带路径，turn 开始前由 router 跑 ffmpeg 预处理 + 转写，
       * transcript 文本 prepend 进 message 发给模型；路径 token 已从 message
       * 剥离。转写失败不阻塞消息发送（输出错误行 + 附说明）。
       */
      mediaPaths?: string[];
    }
  | {
      type: "compact";
      dialogId: string;
      /** Optional user focus instruction from `/compact <focus>`. */
      focus?: string;
    }
  | {
      type: "learn-history";
      limit: number;
    }
  | {
      type: "self-update";
      /**
       * true（缺省）= 先检查是否有新版本，确知已最新时直接告知并跳过安装；
       * false = 跳过检查直接安装（/update force）。
       */
      checkFirst?: boolean;
    }
  | {
      type: "self-update-status";
    }
  | {
      type: "theme-refresh";
    }
  | {
      type: "cwd-refresh";
      /**
       * 切换成功后要写入对话历史的切换消息（agent 下一 turn 可读到），
       * 格式与 /switch 的切换消息同语义。缺省时（如仅重测 gitStatus）
       * 不写对话历史。
       */
      switchMessage?: string;
    }
  | {
      type: "shell-command";
      command: string;
    }
  | {
      /** /login：TUI 内发起浏览器 device-code 登录，成功后热写 env.AUTH_TOKEN。 */
      type: "login";
      /** /login 后的原始参数（如 ["--server", "https://..."]），交由执行器校验。 */
      args?: string[];
    }
  | {
      /** /auth：TUI 内 provider OAuth 查看状态、授权与注销。 */
      type: "auth";
      args?: string[];
    }
  | {
      type: "pick-agent";
    }
  | {
      type: "switch-agent";
      target: string;
    }
  | {
      type: "list-agents";
    }
  | {
      type: "pick-dialog";
    }
  | {
      /**
       * `/paste`：显式读系统剪贴板（图像优先，可降级文本），与 Ctrl+V 共用
       * readlineWorkspace 的同一份剪贴板流程。fallback，不是原生粘贴的替代。
       */
      type: "paste-clipboard";
    }
  | {
      type: "set-locale";
      locale: "zh" | "en";
    }
  | {
      type: "set-mouse";
      enabled: boolean;
    }
  | {
      type: "set-math";
      enabled: boolean;
    }
  | {
      type: "set-altscreen";
      enabled: boolean;
    }
  | {
      type: "clear";
      dialogId?: string;
    }
  | {
      type: "exit";
      restart?: boolean;
    }
  | {
      /**
       * `/transcribe <path> [--from T] [--to T] [--lang L] [--denoise L]`：
       * 空闲路径下由 router 立即执行（ffmpeg 预处理 → /api/transcribe-media
       * → 保存 txt/srt），产出的 transcript 块塞进 state.pendingTranscripts，
       * 随下一条用户消息发给模型。
       */
      type: "transcribe";
      path: string;
      fromSec?: number;
      toSec?: number;
      lang?: string;
      denoise?: "off" | "light" | "strong";
    };

export type TuiInputResult = {
  nextState: TuiState;
  output: string;
  action?: TuiAction;
};

export type TuiKeyInfo = {
  name?: string;
  ctrl?: boolean;
  shift?: boolean;
  meta?: boolean;
};

export type TuiInputKeyResult = {
  buffer: string;
  cursorPos?: number;
  submit?: string;
  abort?: boolean;
  redraw?: boolean;
  /** Ctrl+O：原地展开/收起工具调用详情（不改草稿）。 */
  toggleToolDetails?: boolean;
};
