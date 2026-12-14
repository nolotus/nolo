import { useWebMediaSrc } from "render/web/ui/useWebMediaSrc";
import { API_ENDPOINTS } from "database/config";
// 文件路径: chat/messages/web/ToolMessageContent.tsx

import { useChatUiPreferences } from "app/settings/userPreferencesStore";
import { isTreeListingCommand } from "./shellTreeCommand";

import * as stylex from "@stylexjs/stylex";
import React, { useState, useEffect, useMemo } from "react";
import {
  FileText as LuFileText,
  Image as LuImage,
  ExternalLink as LuExternalLink,
  Triangle as LuTriangle,
  Table as LuTable,
  ShieldAlert as LuShieldAlert,
  FileWarning as LuFileWarning,
  Terminal as LuTerminal,
  ChevronDown as LuChevronDown,
  ChevronUp as LuChevronUp,
  Circle as LuCircle,
  Check as LuCheck,
  Save as LuSave,
  Video as LuVideo,
  Download as LuDownload,
  Copy as LuCopy,
  Users as LuUsers,
  Database as LuDatabase,
  Trash2 as LuTrash2,
  Pencil as LuPencil,
  Maximize2 as LuMaximize2,
  Layers as LuLayers,
} from "lucide-react";
import { useAppDispatch, useAppSelector } from "app/store";
import { useStore } from "core/plainStoreReact";
import { readFileContent } from "database/dbSlice";
import ImagePreviewModal from "render/web/ui/modal/ImagePreviewModal";
import NoloEditor from "create/editor/Editor";
import { messagesStyles as styles } from "./messagesStyles";
import { toolMessageContentStyles as contentStyles } from "./toolMessageContentStyles";
import "./messagesStylexEscapeHatch.css";
import CreateAgentToolCard from "./CreateAgentToolCard";
import PrepareAgentDraftToolCard from "./PrepareAgentDraftToolCard";
import UpdateAgentToolCard from "./UpdateAgentToolCard";
import AppDeployCard from "./AppDeployCard";
import { HtmlArtifactResultCard } from "./HtmlArtifactResultCard";
import MediaJobToolCard from "./MediaJobToolCard";
import MediaStepCard from "./MediaStepCard";
import ApplyLineEditsPreviewViewer from "./ApplyLineEditsPreviewViewer";
import { DiffViewer } from "./DiffViewer";
import { ToolProps, guessLanguageFromPath } from "./ToolMessageTypes";
import { handleSendMessage } from "chat/dialog/dialogSlice";
import { useCurrentUser } from "identity";
import { toast } from "app-contracts/toast"
import { asOptionalTrimmedString } from "core/optionalString";
import { foldHomePath } from "core/foldHomePath";
import { createDocState } from "render/page/docStore";
import { CollapsibleToolText, withLiteralClass } from "./toolMessageShared";
import { previewToolText, shouldPreviewToolText } from "../toolPresentation";
import { useCurrentSpaceId } from "create/space/spaceCurrentStore";
import { publishChatInputSeed } from "chat/hooks/useChatInputSeed";

/* --- 代码文件预览（用于 readFile 等：只看最终文件） --- */

export function formatHomePath(path: string): string {
  if (!path) return "";
  return foldHomePath(path);
}

export const ReadToolTreeViewer: React.FC<{
  items: Array<{ path: string; rangeLabel?: string }>;
}> = ({ items }) => {
  if (!items || items.length === 0) return null;
  const count = items.length;
  return (
    <div  {...withLiteralClass("read-tool-tree-widget", contentStyles.treeWidget)}>
      <div  {...withLiteralClass("rtt-header", contentStyles.rttHeader)}>
        <span  {...withLiteralClass("rtt-bullet", contentStyles.rttBullet)}>•</span>
        <span  {...withLiteralClass("rtt-title", contentStyles.rttTitle)}>Read</span>
        <span  {...withLiteralClass("rtt-count", contentStyles.rttCount)}>({count})</span>
      </div>
      <div  {...withLiteralClass("rtt-list", contentStyles.rttList)}>
        {items.map((item, index) => {
          const isLast = index === count - 1;
          const connector = isLast ? "└── " : "├── ";
          const formattedPath = formatHomePath(item.path);
          let pathWithRange = formattedPath;
          if (/(:[0-9]+(-[0-9]+)?(,[0-9]+(-[0-9]+)?)*)$/.test(pathWithRange)) {
          } else if (item.rangeLabel) {
            pathWithRange = item.rangeLabel.startsWith(":")
              ? `${pathWithRange}${item.rangeLabel}`
              : `${pathWithRange}:${item.rangeLabel}`;
          }
          return (
            <div key={index}  {...withLiteralClass("rtt-item", contentStyles.rttItem)}>
              <span  {...withLiteralClass("rtt-connector", contentStyles.rttConnector)}>{connector}</span>
              <span  {...withLiteralClass("rtt-path", contentStyles.rttPath)}>{pathWithRange}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
};
export const SearchToolTreeViewer: React.FC<{
  items: Array<{ query: string; path?: string }>;
}> = ({ items }) => {
  if (!items || items.length === 0) return null;
  const count = items.length;
  return (
    <div  {...withLiteralClass("read-tool-tree-widget", contentStyles.treeWidget)}>
      <div  {...withLiteralClass("rtt-header", contentStyles.rttHeader)}>
        <span  {...withLiteralClass("rtt-bullet", contentStyles.rttBullet)}>•</span>
        <span  {...withLiteralClass("rtt-title", contentStyles.rttTitle)}>Search</span>
        <span  {...withLiteralClass("rtt-count", contentStyles.rttCount)}>({count})</span>
      </div>
      <div  {...withLiteralClass("rtt-list", contentStyles.rttList)}>
        {items.map((item, index) => {
          const isLast = index === count - 1;
          const connector = isLast ? "└── " : "├── ";
          let queryText = (item.query || "").trim();
          if (item.path) {
            const formattedPath = formatHomePath(item.path);
            if (formattedPath) queryText = queryText ? `${queryText} in ${formattedPath}` : formattedPath;
          }
          return (
            <div key={index}  {...withLiteralClass("rtt-item", contentStyles.rttItem)}>
              <span  {...withLiteralClass("rtt-connector", contentStyles.rttConnector)}>{connector}</span>
              <span  {...withLiteralClass("rtt-path", contentStyles.rttPath)}>{queryText}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export const FetchToolTreeViewer: React.FC<{ items: Array<{ url: string }> }> = ({
  items,
}) => {
  if (!items || items.length === 0) return null;
  const count = items.length;
  return (
    <div  {...withLiteralClass("read-tool-tree-widget", contentStyles.treeWidget)}>
      <div  {...withLiteralClass("rtt-header", contentStyles.rttHeader)}>
        <span  {...withLiteralClass("rtt-bullet", contentStyles.rttBullet)}>•</span>
        <span  {...withLiteralClass("rtt-title", contentStyles.rttTitle)}>Fetch</span>
        <span  {...withLiteralClass("rtt-count", contentStyles.rttCount)}>({count})</span>
      </div>
      <div  {...withLiteralClass("rtt-list", contentStyles.rttList)}>
        {items.map((item, index) => {
          const isLast = index === count - 1;
          const connector = isLast ? "└── " : "├── ";
          const urlText = (item.url || "").trim() || "webpage";
          return (
            <div key={index}  {...withLiteralClass("rtt-item", contentStyles.rttItem)}>
              <span  {...withLiteralClass("rtt-connector", contentStyles.rttConnector)}>{connector}</span>
              <span  {...withLiteralClass("rtt-path", contentStyles.rttPath)}>{urlText}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

const FetchViewer: React.FC<ToolProps> = ({ rawData, isError, toolArgs }) => {
  if (isError || rawData == null) return null;
  let url = "";
  if (typeof rawData === "string") {
    const resolved = rawData.match(/\[Resolved URL\]\s*(\S+)/);
    const inline = rawData.match(/\(URL:\s*([^)\s]+)\)/);
    url = (resolved?.[1] || inline?.[1] || "").trim();
  }
  if (!url) {
    url = asOptionalTrimmedString(toolArgs?.url) ?? "";
  }
  if (!url) return null;
  return <FetchToolTreeViewer items={[{ url }]} />;
};

const SearchViewer: React.FC<ToolProps> = ({ rawData, isError }) => {
  if (isError || rawData == null) return null;
  const data = typeof rawData === "object" ? (rawData as Record<string, any>) : {};
  const query =
    asOptionalTrimmedString(data.query) ||
    asOptionalTrimmedString(data.pattern) ||
    asOptionalTrimmedString(data.glob) ||
    (typeof rawData === "string" ? rawData : "");
  const path = asOptionalTrimmedString(data.path) || asOptionalTrimmedString(data.filePath);

  return <SearchToolTreeViewer items={[{ query, path }]} />;
};
/**
 * Normalize readFile payloads for UI.
 * Chat never dumps file body — agents may read hundreds of files; path + line
 * stats are enough for humans scanning the trajectory.
 */
function normalizeCodePreviewRawData(rawData: unknown): {
  path: string;
  rangeLabel: string;
  hasPayload: boolean;
} {
  const countLines = (text: string) => {
    if (!text) return 0;
    let lines = 1;
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10) lines += 1;
    }
    return lines;
  };

  if (typeof rawData === "string") {
    const lines = countLines(rawData);
    return {
      path: "",
      rangeLabel: lines > 0 ? `${lines} lines` : "",
      hasPayload: rawData.length > 0,
    };
  }
  if (!rawData || typeof rawData !== "object") {
    return { path: "", rangeLabel: "", hasPayload: false };
  }
  const data = rawData as Record<string, any>;
  const path =
    asOptionalTrimmedString(data.filePath) ||
    asOptionalTrimmedString(data.path) ||
    asOptionalTrimmedString(data.response?.filePath) ||
    asOptionalTrimmedString(data.request?.filePath) ||
    asOptionalTrimmedString(data.request?.path) ||
    "";

  let content = "";
  if (typeof data.content === "string") content = data.content;
  else if (Array.isArray(data.lines)) content = data.lines.join("\n");
  else if (typeof data.response?.content === "string") content = data.response.content;
  else if (typeof data.response?.newContent === "string") content = data.response.newContent;
  else if (typeof data.text === "string") content = data.text;

  const start = data.startLine ?? data.response?.startLine;
  const end = data.endLine ?? data.response?.endLine;
  const total = data.totalLines ?? data.response?.totalLines;
  const rangeParts: string[] = [];
  if (typeof start === "number" && typeof end === "number") {
    rangeParts.push(`L${start}–${end}`);
    if (typeof total === "number" && total > 0) {
      rangeParts.push(`${total} lines`);
    }
  } else if (typeof total === "number" && total > 0) {
    rangeParts.push(`${total} lines`);
  } else if (content) {
    rangeParts.push(`${countLines(content)} lines`);
  }
  if (data.truncated === true) rangeParts.push("truncated");

  return {
    path,
    rangeLabel: rangeParts.join(" · "),
    hasPayload: Boolean(path || content || rangeParts.length),
  };
}

/** readFile UI: tree representation matching spec. */
const CodePreviewViewer: React.FC<ToolProps> = ({ rawData, isError, t }) => {
  if (isError || rawData == null || rawData === "") return null;

  const { path, rangeLabel, hasPayload } = normalizeCodePreviewRawData(rawData);
  if (!hasPayload) return null;

  const formattedPath = formatHomePath(path) || t("codeEdit.unnamedFile", "file");
  if (path) {
    let rangeSpec = "";
    if (rawData && typeof rawData === "object") {
      const data = rawData as Record<string, any>;
      const start = data.startLine ?? data.response?.startLine;
      const end = data.endLine ?? data.response?.endLine;
      if (typeof start === "number" && typeof end === "number") {
        rangeSpec = `${start}-${end}`;
      }
    }
    return (
      <ReadToolTreeViewer
        items={[{ path, rangeLabel: rangeSpec }]}
      />
    );
  }

  return (
    <div
      {...withLiteralClass("code-preview-widget code-preview-widget--meta", contentStyles.codePreview)}
      title={path || undefined}
    >
      <LuFileText size={13} {...withLiteralClass("u-dim", contentStyles.dimText)} aria-hidden="true" />
      <span  {...withLiteralClass("cp-path", contentStyles.cpPath)}>{formattedPath}</span>
      {rangeLabel ? (
        <span {...withLiteralClass("cp-meta u-dim u-text-xs", contentStyles.cpMeta)}>{rangeLabel}</span>
      ) : null}
    </div>
  );
};

/* --- 代码修改预览（用于 applyLineEdits / writeFile：最终文件 + 可选 diff） --- */

export function isNewFileCodeChange(
  rawData: { response?: { created?: unknown }; created?: unknown } | null | undefined,
): boolean {
  // 只认显式创建信号：纯新增 diff 也可能是既有文件追加，缺少元数据时保留原渲染。
  return rawData?.response?.created === true || rawData?.created === true;
}

const CodeChangeViewer: React.FC<ToolProps> = ({ rawData, isError, t }) => {
  const { showNewFileDiff } = useChatUiPreferences();
  const [view, setView] = useState<"final" | "diff">("final");

  const path =
    rawData?.filePath ||
    rawData?.request?.filePath ||
    rawData?.response?.filePath ||
    "Unknown";

  const language = useMemo(() => guessLanguageFromPath(path), [path]);

  const newContent: string =
    rawData?.response?.newContent ??
    rawData?.newContent ??
    rawData?.content ??
    rawData?.request?.content ??
    "";

  const finalSlateValue = useMemo(
    () =>
      [
        {
          type: "code-block",
          language,
          children: [{ text: newContent }],
        },
      ] as any,
    [newContent, language]
  );

  if (isError || !rawData) return null;

  const diffPieces: Array<{
    value: string;
    added?: boolean;
    removed?: boolean;
  }> = Array.isArray(rawData.response?.diff)
      ? rawData.response.diff
      : Array.isArray(rawData.diff)
        ? rawData.diff
        : [];

  const isLong = shouldPreviewToolText(newContent);

  const hasDiff = diffPieces.length > 0;
  const hideNewFileBody = isNewFileCodeChange(rawData) && !showNewFileDiff;

  return (
    <div data-hook="messages-esc-t-content-block" {...withLiteralClass("t-content-block code-change-widget", contentStyles.contentBlock)}>
      <div  {...withLiteralClass("cp-header", contentStyles.cpHeader)}>
        <div {...withLiteralClass("u-flex u-items-center u-gap-2 u-flex-1 u-min-w-0", contentStyles.minWidth0)}>
          <LuFileText size={14} {...withLiteralClass("u-dim", contentStyles.dimText)} aria-hidden="true" />
          <span  {...withLiteralClass("cp-path", contentStyles.cpPath)}>{path}</span>
        </div>
        {!hideNewFileBody && <div  {...withLiteralClass("cc-toggle", contentStyles.toggle)}>
          <button
            type="button"
            className={view === "final" ? "on" : ""}
            onClick={() => setView("final")}
          >
            {t("codeEdit.viewFinal") || "Final"}
          </button>
          <button
            type="button"
            className={view === "diff" ? "on" : ""}
            onClick={() => setView("diff")}
            disabled={!hasDiff}
          >
            {t("codeEdit.viewDiff") || "Diff"}
          </button>
        </div>}
      </div>

      {!hideNewFileBody && (view === "diff" ? (
        <DiffViewer parts={diffPieces} filePath={path} />
      ) : isLong ? (
        <div  {...withLiteralClass("editor-scroller compact", contentStyles.editorScroller, contentStyles.editorCompact)}>
          <CollapsibleToolText text={newContent}  {...withLiteralClass("code-dump", contentStyles.codeDump)} />
        </div>
      ) : (
        <div  {...withLiteralClass("editor-scroller compact", contentStyles.editorScroller, contentStyles.editorCompact)}>
          <NoloEditor initialValue={finalSlateValue} readOnly />
        </div>
      ))}
    </div>
  );
};

/* --- Shell 执行结果 / 危险命令拦截 --- */

/**
 * 长命令（如粘贴的整段路径/脚本）默认只挂预览到 DOM，
 * 点击「展开命令」才渲染全文，避免撑爆终端窗口头部。
 */
const SHELL_CMD_PREVIEW_CHARS = 240;
const SHELL_CMD_PREVIEW_LINES = 3;

const ShellCommandCode: React.FC<{ text: string }> = ({ text }) => {
  const [expanded, setExpanded] = useState(false);
  const meta = useMemo(
    () => previewToolText(text, SHELL_CMD_PREVIEW_CHARS, SHELL_CMD_PREVIEW_LINES),
    [text]
  );
  const display = expanded || !meta.truncated ? text : meta.preview;

  return (
    <code  {...withLiteralClass("shell-cmd", contentStyles.shellCmd)}>
      {display}
      {!expanded && meta.truncated ? "…" : null}
      {meta.truncated ? (
        <button
          type="button"
          className="btn-tiny"
          style={{ marginLeft: 8 }}
          onClick={(event) => {
            event.stopPropagation();
            setExpanded((v) => !v);
          }}
        >
          {expanded ? "收起" : `展开命令 (${meta.totalChars.toLocaleString()} 字符)`}
        </button>
      ) : null}
    </code>
  );
};

const ExecShellViewer: React.FC<ToolProps> = ({
  rawData,
  isError,
  t,
  presentation = "default",
}) => {
  const { showShellTreeOutput } = useChatUiPreferences();
  const dispatch = useAppDispatch();
  if (isError || !rawData) return null;

  // Desktop path may leave a plain-text summary before projection; show it as stdout.
  const normalized =
    typeof rawData === "string"
      ? { command: "", cwd: "", stdout: rawData, stderr: "", exitCode: undefined as number | undefined, blocked: false, requireUnsafe: false }
      : rawData;

  const command: string = normalized.command || "";
  const cwd: string = normalized.cwd || "";
  const blocked = !!normalized.blocked;
  const requireUnsafe = !!normalized.requireUnsafe;
  const stdout = normalized.stdout || "";
  const stderr = normalized.stderr || "";
  const exitCode = normalized.exitCode;
  /** Row label already has the command — expand body is result-only. */
  const contentOnly = presentation === "groupDetail";

  const handleUnsafeRun = () => {
    if (!command) return;
    const prefix = cwd ? `在目录 ${cwd} 下，` : "";
    const userInput =
      prefix +
      "请使用 unsafe:true 再次执行刚才的 shell 命令：\n" +
      command;

    dispatch(
      handleSendMessage({
        userInput,
      } as any)
    );
  };

  if (blocked) {
    return (
      <div data-hook="messages-esc-t-content-block" {...withLiteralClass("t-content-block code-change-block", contentStyles.contentBlock)}>
        <div  {...withLiteralClass("t-block-header", contentStyles.blockHeader)}>
          <div {...withLiteralClass("t-badge warning", contentStyles.badge, contentStyles.badgeWarning)}>
            <LuShieldAlert size={14} aria-hidden="true" />
          </div>
          <div {...withLiteralClass("u-flex-col u-flex-1 u-min-w-0", contentStyles.minWidth0)}>
            <span {...withLiteralClass("u-font-bold u-text-sm u-error-text", contentStyles.errorText, contentStyles.boldText)}>
              {t("bash.blockedTitle", "危险命令已被拦截")}
            </span>
            {command && (
              <span {...withLiteralClass("u-font-mono u-text-xs u-dim", contentStyles.monoDim)}>
                {cwd ? `${cwd} $ ${command}` : command}
              </span>
            )}
          </div>
        </div>

        {requireUnsafe && (
          <>
            <p  {...withLiteralClass("t-block-desc", contentStyles.blockDesc)}>
              {t("bash.blockedDesc", "该命令被检测为高危操作，默认未执行。如确有必要，请确认风险后继续。")}
            </p>
            <div className="t-btn-row">
              <button type="button" data-hook="messages-esc-btn-primary-sm" {...withLiteralClass("btn-primary-sm", contentStyles.primaryButton)} onClick={handleUnsafeRun}>
                <LuTerminal size={14} style={{ marginRight: 4 }} aria-hidden="true" />
                {t("bash.runUnsafe", "仍要执行（unsafe）")}
              </button>
            </div>
          </>
        )}
      </div>
    );
  }

  const statusColor = exitCode === 0 ? "var(--success)" : exitCode === undefined ? "var(--textQuaternary)" : "var(--error)";
  const hideTreeOutput = isTreeListingCommand(command) && !showShellTreeOutput;
  const outputBody = hideTreeOutput ? (
    <div {...withLiteralClass("u-dim u-text-xs", contentStyles.dimText)}>
      {t("chat.toolCards.shellTreeHidden", "目录树输出已隐藏，可在对话设置中开启。")}
    </div>
  ) : (
    <>
      {stdout ? <CollapsibleToolText text={String(stdout)}  {...withLiteralClass("term-out", contentStyles.termOut)} /> : null}
      {stderr ? <CollapsibleToolText text={String(stderr)}  {...withLiteralClass("term-err", contentStyles.termErr)} /> : null}
      {!stdout && !stderr && (
        <div {...withLiteralClass("u-dim u-text-xs u-flex u-items-center u-justify-center", contentStyles.dimText)} style={{ padding: "20px 0", fontStyle: "italic" }}>
          {t("bash.noOutput") || "(No output)"}
        </div>
      )}
    </>
  );

  // Tool-group row already shows "查看历史 · git …" — only mount result text.
  if (contentOnly) {
    return (
      <div data-hook="messages-esc-t-content-block" {...withLiteralClass("t-content-block bash-viewer bash-viewer--group-detail", contentStyles.contentBlock, contentStyles.bashViewer, contentStyles.bashViewerGroupDetail)}>
        {exitCode !== undefined && exitCode !== 0 && (
          <div  {...withLiteralClass("bash-result-meta", contentStyles.bashResultMeta)}>
            <span  {...withLiteralClass("shell-exit-code", contentStyles.shellExit)}>
              {t("bash.exitCode", { code: exitCode })}
            </span>
            <LuCircle size={8} fill={statusColor} color={statusColor} aria-hidden="true" />
          </div>
        )}
        <div data-hook="messages-esc-bash-output" {...withLiteralClass("bash-output-area bash-output-area--group-detail", contentStyles.bashOutput, contentStyles.bashOutputGroupDetail)}>
          {outputBody}
        </div>
      </div>
    );
  }

  return (
    <div  data-hook="messages-esc-t-content-block" {...withLiteralClass("t-content-block bash-viewer professional", contentStyles.contentBlock, contentStyles.bashViewer)}>
      <div  {...withLiteralClass("bash-terminal-window", contentStyles.bashTerminal)}>
        <div  {...withLiteralClass("bash-prompt-line", contentStyles.bashPromptLine)}>
          <span  {...withLiteralClass("bash-prompt-char", contentStyles.bashPromptChar)}>&gt;_</span>
          <ShellCommandCode text={cwd ? `${cwd} $ ${command}` : command} />
          <div  {...withLiteralClass("shell-meta-inline", contentStyles.shellMeta)}>
            {exitCode !== undefined && (
              <span  {...withLiteralClass("shell-exit-code", contentStyles.shellExit)}>
                {t("bash.exitCode", { code: exitCode })}
              </span>
            )}
            <LuCircle size={8} fill={statusColor} color={statusColor} aria-hidden="true" />
          </div>
        </div>

        <div data-hook="messages-esc-bash-output" {...withLiteralClass("bash-output-area", contentStyles.bashOutput)} style={{ maxHeight: 360 }}>
          {outputBody}
        </div>
      </div>
    </div>
  );
};

/* --- 写文件冲突视图（文件已存在但未覆盖） --- */

const WriteFileConflictViewer: React.FC<ToolProps> = ({ rawData, isError, t }) => {
  const dispatch = useAppDispatch();
  if (isError || !rawData) return null;

  const filePath: string =
    rawData.filePath ||
    rawData.response?.filePath ||
    rawData.request?.filePath ||
    "Unknown";

  const msg: string =
    rawData.serverMessage ||
    "目标文件已存在，且本次调用未允许覆盖，因此没有进行写入。";

  const handleConfirmOverwrite = () => {
    const userInput = t("codeEdit.confirmOverwritePrompt", {
      defaultValue: `刚才尝试写入文件 ${filePath} 时发现文件已存在，且未覆盖。请确认覆盖该文件，并使用你刚才生成的最新内容。`,
      path: filePath
    });

    dispatch(
      handleSendMessage({
        userInput,
      } as any)
    );
  };

  return (
    <div data-hook="messages-esc-t-content-block" {...withLiteralClass("t-content-block code-change-block", contentStyles.contentBlock)}>
      <div  {...withLiteralClass("t-block-header", contentStyles.blockHeader)}>
        <div {...withLiteralClass("t-badge warning", contentStyles.badge, contentStyles.badgeWarning)}>
          <LuFileWarning size={14} aria-hidden="true" />
        </div>
        <div className="u-flex-col u-flex-1 u-min-w-0">
          <span {...withLiteralClass("u-font-bold u-text-sm u-error-text", contentStyles.errorText, contentStyles.boldText)}>
            {t("codeEdit.conflictTitle") || "File Conflict"}
          </span>
          <span {...withLiteralClass("u-font-mono u-text-xs u-dim", contentStyles.monoDim)}>{filePath}</span>
        </div>
      </div>

      <p  {...withLiteralClass("t-block-desc", contentStyles.blockDesc)}>
        {t("codeEdit.conflictMsg") || msg}
      </p>

      <div className="t-btn-row">
        <button type="button" data-hook="messages-esc-btn-primary-sm" {...withLiteralClass("btn-primary-sm", contentStyles.primaryButton)} onClick={handleConfirmOverwrite}>
          {t("codeEdit.overwrite") || "Overwrite"}
        </button>
      </div>
    </div>
  );
};

/* --- 其他组件保留 --- */

const GeminiImageItem: React.FC<{
  file: any;
  index: number;
  onPreview: any;
  t: any;
}> = ({ file, index, onPreview, t }) => {
  const dispatch = useAppDispatch();
  const spaceId = useCurrentSpaceId();
  const originalSrc = file?.fileUrl || (file?.fileId ? `${API_ENDPOINTS.DATABASE}/file/content/${encodeURIComponent(file.fileId)}` : null);
  const mediaSrc = useWebMediaSrc(originalSrc, { spaceId });
  const [localUrl, setUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<"loading" | "loaded" | "error">(
    "loading"
  );

  useEffect(() => {
    if (!file?.fileId) {
      setUrl(null);
      setStatus("loading");
      return;
    }

    let active = true;
    let objectUrl: string | null = null;

    setUrl(null);
    setStatus("loading");

    dispatch(readFileContent({ fileId: file.fileId, useServerFallback: false }))
      .unwrap()
      .then(({ blob }: { blob: Blob }) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
        setStatus("loaded");
      })
      .catch(() => {
        if (active) setStatus("error");
      });

    return () => {
      active = false;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [dispatch, file?.fileId]);

  const name =
    file?.metadata?.originalName ||
    t("imgOpts.defaultName", `Image ${index + 1}`);

  const cardStyle: React.CSSProperties = {
    margin: 0,
    padding: 0,
    font: "inherit",
    color: "inherit",
    textAlign: "left",
    width: "100%",
    appearance: "none",
  };

  const url = localUrl || mediaSrc;
  if (url) {
    return (
      <button
        type="button"
         data-hook="messages-esc-g-img-card" {...withLiteralClass("g-img-card loaded", contentStyles.imageCard)}
        style={cardStyle}
        onClick={() => onPreview(localUrl || originalSrc, name)}
        aria-label={name}
      >
        <img src={url} alt="" loading="lazy" {...withLiteralClass("g-img", contentStyles.image)} />
        <div  {...withLiteralClass("g-img-overlay", contentStyles.imageOverlay)} aria-hidden="true">
          <span {...withLiteralClass("u-truncate", contentStyles.truncate)}>{name}</span>
          <LuExternalLink size={14} aria-hidden="true" />
        </div>
      </button>
    );
  }

  return (
    <div data-hook="messages-esc-g-img-card" {...withLiteralClass(`g-img-card ${status}`, contentStyles.imageCard)}>
      <div  {...withLiteralClass("g-img-skeleton", contentStyles.imageSkeleton)} />
    </div>
  );
};

const GeminiGallery: React.FC<ToolProps> = ({ rawData, isError, t }) => {
  const dispatch = useAppDispatch();
  const spaceId = useCurrentSpaceId();
  const [preview, setPreview] = useState<{ url: string; alt: string } | null>(
    null
  );
  const files = Array.isArray(rawData?.files) ? rawData.files : [];
  const firstFile = files[0];
  const firstOriginalSrc =
    firstFile?.fileUrl ||
    firstFile?.url ||
    (firstFile?.fileId
      ? `${API_ENDPOINTS.DATABASE}/file/content/${encodeURIComponent(firstFile.fileId)}`
      : null);
  const firstDownloadSrc = useWebMediaSrc(firstOriginalSrc, { spaceId });
  if (isError || !rawData) return null;

  const count = rawData.imageCount ?? files.length;
  const isZeroImages = count === 0;
  const countLabel = isZeroImages
    ? t("gemini.empty", "未生成图片")
    : t("gemini.count", `${count} images generated`).replace(
        "{{count}}",
        String(count)
      );

  return (
    <div
      data-hook="messages-esc-t-content-block"
      {...withLiteralClass(
        "t-content-block",
        contentStyles.contentBlock,
        files.length === 1 && contentStyles.imageContentBlockSingle
      )}
    >
      <div  {...withLiteralClass("t-block-header", contentStyles.blockHeader)}>
        <div
          {...withLiteralClass(
            isZeroImages ? "t-badge warning" : "t-badge info",
            contentStyles.badge,
            isZeroImages ? contentStyles.badgeWarning : contentStyles.badgeInfo
          )}
        >
          <LuImage size={14} aria-hidden="true" />
        </div>
        <div className="u-min-w-0">
          <span {...withLiteralClass("u-font-bold u-text-sm", contentStyles.blockTitle)}>
            {t("gemini.title", "Image Generation")}
          </span>
          <span
            {...withLiteralClass("u-text-xs u-dim", contentStyles.dimText)}
            style={{ marginLeft: 8, ...(isZeroImages ? { color: "var(--error, #ef4444)" } : {}) }}
          >
            {countLabel}
          </span>
        </div>
      </div>
      {rawData.text && <p  {...withLiteralClass("t-block-desc", contentStyles.blockDesc)}>{rawData.text}</p>}
      <div data-hook={files.length === 1 ? "messages-esc-g-grid-cols-1" : undefined} {...withLiteralClass(`g-grid ${files.length === 1 ? "cols-1" : "cols-fill"}`, contentStyles.imageGrid, files.length === 1 && contentStyles.imageGridCols1)}>
        {files.map((f: any, i: number) => (
          <GeminiImageItem
            key={f.fileId || i}
            file={f}
            index={i}
            t={t}
            onPreview={(url: string, alt: string) => setPreview({ url, alt })}
          />
        ))}
      </div>
      {files.length > 0 && (() => {
        const firstName =
          firstFile?.metadata?.originalName || t("imgOpts.defaultName", "image.png");
        const isSvgOutput =
          String(firstFile?.metadata?.mimeType || "").toLowerCase() === "image/svg+xml" ||
          String(firstName).toLowerCase().endsWith(".svg");
        const downloadHref = firstDownloadSrc || firstOriginalSrc;

        return (
          <div
            data-hook="messages-esc-g-img-actions"
            {...withLiteralClass("g-img-actions", contentStyles.imageActionBar)}
          >
            <button
              type="button"
              data-hook="messages-esc-g-img-action-btn"
              {...withLiteralClass("g-img-action-btn", contentStyles.imageActionBtn)}
              onClick={() =>
                publishChatInputSeed({
                  text: t("gemini.actions.editSeed", "继续修改这张图："),
                  mode: "replace",
                  focus: true,
                })
              }
            >
              <LuPencil size={12} aria-hidden="true" />
              <span>{t("gemini.actions.edit", "继续改这张")}</span>
            </button>
            <button
              type="button"
              data-hook="messages-esc-g-img-action-btn"
              {...withLiteralClass("g-img-action-btn", contentStyles.imageActionBtn)}
              onClick={() =>
                dispatch(
                  handleSendMessage({
                    userInput: t(
                      "gemini.actions.upscale4kSeed",
                      "将上一张图放大到 4K 高清，保持原有细节不变"
                    ),
                  } as any)
                )
              }
            >
              <LuMaximize2 size={12} aria-hidden="true" />
              <span>{t("gemini.actions.upscale4k", "放大 4K")}</span>
            </button>
            {!isSvgOutput && (
              <button
                type="button"
                data-hook="messages-esc-g-img-action-btn"
                {...withLiteralClass("g-img-action-btn", contentStyles.imageActionBtn)}
                onClick={() =>
                  dispatch(
                    handleSendMessage({
                      userInput: t(
                        "gemini.actions.svgSeed",
                        "将上一张图转为可编辑分层 SVG"
                      ),
                    } as any)
                  )
                }
              >
                <LuLayers size={12} aria-hidden="true" />
                <span>{t("gemini.actions.svg", "转分层 SVG")}</span>
              </button>
            )}
            {files.length === 1 && downloadHref && (
              <a
                href={downloadHref}
                download={firstName}
                data-hook="messages-esc-g-img-action-btn"
                {...withLiteralClass("g-img-action-btn", contentStyles.imageActionBtn)}
              >
                <LuDownload size={12} aria-hidden="true" />
                <span>{t("gemini.actions.download", "下载")}</span>
              </a>
            )}
          </div>
        );
      })()}
      <ImagePreviewModal
        imageUrl={preview?.url ?? null}
        spaceId={spaceId}
        alt={preview?.alt}
        onClose={() => setPreview(null)}
      />
    </div>
  );
};

/* --- 小红书账号画像 --- */

const unwrapXhsResult = (rawData: any) => {
  if (!rawData) return null;
  if (typeof rawData.ok === "boolean") return rawData;
  if (rawData.rawData && typeof rawData.rawData.ok === "boolean") {
    return rawData.rawData;
  }
  return null;
};

const formatXhsTopNote = (note: any) => {
  if (!note) return "";
  const title = note.title || note.noteId || "";
  const count = typeof note.count === "number" ? note.count.toLocaleString() : "";
  return title ? `${title} (${count})` : count;
};

const ReadXhsProfileCard: React.FC<ToolProps> = ({ rawData, isError, t }) => {
  const dispatch = useAppDispatch();
  const result = unwrapXhsResult(rawData);
  const failed = isError || result?.ok === false;

  const data = result?.data;
  const profile: any = data?.profile || {};
  const notes: any[] = Array.isArray(data?.notes) ? data.notes : [];
  const noteDetails: any[] = Array.isArray(data?.noteDetails) ? data.noteDetails : [];
  const analysis: any = data?.analysis || {};
  const interactionCounts = profile.interactionCounts || {};
  const commentBuckets: any[] = Array.isArray(analysis.commentBuckets)
    ? analysis.commentBuckets
    : [];
  const topLikedComments: any[] = Array.isArray(analysis.topLikedComments)
    ? analysis.topLikedComments
    : [];

  const collectionStatus =
    result?.collectionStatus ||
    data?.collectionStatus ||
    rawData?.collectionStatus ||
    rawData?.data?.collectionStatus;

  const nextSuggestedAction =
    collectionStatus?.nextSuggestedAction ||
    result?.nextSuggestedAction ||
    data?.nextSuggestedAction ||
    rawData?.nextSuggestedAction ||
    rawData?.data?.nextSuggestedAction;

  const diagnostic =
    result?.diagnostic ||
    data?.diagnostic ||
    rawData?.diagnostic ||
    rawData?.data?.diagnostic;

  const formatNum = (n: any) =>
    typeof n === "number" ? n.toLocaleString() : String(n ?? "—");

  const handleSuggestedActionClick = (action: string, label: string) => {
    let cmd = "";
    if (action === "read_more_notes") {
      cmd = "请多读取 1 步更多笔记";
    } else if (action === "read_visible_details") {
      cmd = "请读取公开笔记详情和首屏评论";
    } else if (action === "save_to_table") {
      cmd = "请保存到表格";
    } else if (action === "stop_anonymous_unavailable" || action === "manual_login") {
      cmd = "请说明匿名公开访问不可见的原因";
    } else if (action === "read_comments") {
      cmd = "请基于当前匿名公开快照分析，说明评论未采集";
    } else {
      cmd = label || "执行下一步操作";
    }
    dispatch(
      handleSendMessage({
        userInput: cmd,
      } as any)
    );
  };

  const renderCollectionStatus = () => {
    if (!collectionStatus) return null;
    return (
      <div style={{
        marginTop: 12,
        padding: 10,
        borderRadius: 6,
        background: "var(--bgSecondary, #f5f5f5)",
        border: "1px solid var(--borderSubtle, #e5e5e5)",
        fontSize: 12,
      }}>
        <div style={{ fontWeight: 600, marginBottom: 6, display: "flex", alignItems: "center", gap: 6 }}>
          <LuDatabase size={13} aria-hidden="true" />
          <span>采集状态</span>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: "6px 12px", opacity: 0.8 }}>
          <div>模式：{collectionStatus.mode === "assisted" ? "辅助自动化" : "保守读取"}</div>
          <div>当前操作：{
            collectionStatus.action === "snapshot" ? "单页快照" :
            collectionStatus.action === "read_more_notes" ? "读取更多笔记" :
            collectionStatus.action === "read_visible_details" ? "读取公开详情与首屏评论" :
            collectionStatus.action === "read_comments" ? "评论未采集" :
            collectionStatus.action === "stop_anonymous_unavailable" ? "匿名不可见" :
            collectionStatus.action || "—"
          }</div>
          {collectionStatus.assistedStepCount !== undefined && (
            <div>已执行步数：{collectionStatus.assistedStepCount}</div>
          )}
          {collectionStatus.limits && (
            <>
              {collectionStatus.limits.maxAssistedSteps !== undefined && (
                <div>最大步数限制：{collectionStatus.limits.maxAssistedSteps}</div>
              )}
              {collectionStatus.limits.maxScrollPages !== undefined && (
                <div>滚动上限：{collectionStatus.limits.maxScrollPages} 页</div>
              )}
              {collectionStatus.limits.maxCommentPagesPerNote !== undefined && (
                <div>评论上限：{collectionStatus.limits.maxCommentPagesPerNote} 页/篇</div>
              )}
            </>
          )}
        </div>
      </div>
    );
  };

  const renderDiagnostic = () => {
    if (!diagnostic || typeof diagnostic !== "object") return null;
    const isErrorDiagnostic = diagnostic.captchaDetected || diagnostic.loginDetected || diagnostic.code === "risk_limit" || diagnostic.code === "login_required";
    return (
      <div style={{
        marginTop: 10,
        padding: 8,
        borderRadius: 6,
        background: isErrorDiagnostic
          ? "rgba(255, 77, 79, 0.08)"
          : "rgba(250, 173, 20, 0.08)",
        border: isErrorDiagnostic
          ? "1px solid rgba(255, 77, 79, 0.2)"
          : "1px solid rgba(250, 173, 20, 0.2)",
        color: isErrorDiagnostic
          ? "var(--error, #ff4d4f)"
          : "var(--warning, #faad14)",
        fontSize: 11,
        display: "flex",
        alignItems: "flex-start",
        gap: 6,
      }}>
        <LuShieldAlert size={14} style={{ marginTop: 1, flexShrink: 0 }} aria-hidden="true" />
        <div>
          <div style={{ fontWeight: 600 }}>诊断提示：{[diagnostic.code, diagnostic.message].filter(Boolean).join(" - ") || "检测到异常状态"}</div>
          <div style={{ opacity: 0.8, marginTop: 2 }}>
            {[
              diagnostic.loginDetected ? "检测到未登录或需重新登录" : null,
              diagnostic.captchaDetected ? "检测到滑动验证码" : null,
              diagnostic.pageTitle ? `页面标题: ${diagnostic.pageTitle}` : null,
            ].filter(Boolean).join(" · ")}
          </div>
        </div>
      </div>
    );
  };

  const renderNextSuggestedAction = () => {
    if (!nextSuggestedAction) return null;
    return (
      <div style={{
        marginTop: 12,
        padding: 10,
        borderRadius: 6,
        background: "var(--accentLight, rgba(24, 144, 255, 0.08))",
        border: "1px solid var(--accent, rgba(24, 144, 255, 0.2))",
        fontSize: 12,
      }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <div style={{ flex: 1 }}>
            <span style={{ fontWeight: 600, color: "var(--accent, #1890ff)" }}>建议下一步：</span>
            <span style={{ opacity: 0.85 }}>{nextSuggestedAction.reason || "可以执行建议的操作"}</span>
          </div>
          <button
            type="button"
            data-hook="messages-esc-btn-primary-sm"
            {...withLiteralClass("btn-primary-sm", contentStyles.primaryButton)}
            style={{
              background: "var(--accent, #1890ff)",
              color: "#fff",
              border: "none",
              borderRadius: 4,
              padding: "4px 10px",
              cursor: "pointer",
              fontSize: 11,
              fontWeight: 500,
              display: "flex",
              alignItems: "center",
              gap: 4,
            }}
            onClick={() => handleSuggestedActionClick(nextSuggestedAction.action, nextSuggestedAction.label)}
          >
            {nextSuggestedAction.action === "save_to_table" ? <LuSave size={12} aria-hidden="true" /> : <LuDatabase size={12} aria-hidden="true" />}
            {nextSuggestedAction.label || "执行"}
          </button>
        </div>
      </div>
    );
  };

  if (failed) {
    const code = result?.code || "";
    const message =
      result?.message ||
      rawData?.displayData ||
      t("xhs.failed", "读取小红书账号失败");
    const needsLogin = code === "login_required" || code === "not_logged_in";

    return (
      <div data-hook="messages-esc-t-content-block" {...withLiteralClass("t-content-block x-post-card is-error", contentStyles.contentBlock, contentStyles.xPost)}>
        <div  {...withLiteralClass("x-post-card__header", contentStyles.xPostHeader)}>
          <div  {...withLiteralClass("x-post-card__badge is-error", contentStyles.xPostBadge, contentStyles.xPostBadgeError)}>
            <LuTriangle size={15} aria-hidden="true" />
          </div>
          <div  {...withLiteralClass("x-post-card__identity", contentStyles.xPostIdentity)}>
            <div  {...withLiteralClass("x-post-card__title", contentStyles.xPostTitle)}>
              {t("xhs.failedTitle", "小红书账号读取失败")}
            </div>
            {code ? <div  {...withLiteralClass("x-post-card__meta", contentStyles.xPostMeta)}>{code}</div> : null}
          </div>
        </div>
        <div  {...withLiteralClass("x-post-card__text", contentStyles.xPostText)}>{String(message)}</div>
        {needsLogin && (
          <div  {...withLiteralClass("x-post-card__hint", contentStyles.xPostHint)}>
            {t(
              "xhs.loginRequired",
              "匿名公开访问不可见或暂不可用。当前读取器不会登录、复用账号或使用 cookie。"
            )}
          </div>
        )}
        {renderCollectionStatus()}
        {renderDiagnostic()}
        {renderNextSuggestedAction()}
      </div>
    );
  }

  if (!result?.ok || !result.data) return null;

  return (
    <div data-hook="messages-esc-t-content-block" {...withLiteralClass("t-content-block x-post-card", contentStyles.contentBlock, contentStyles.xPost)}>
      <div  {...withLiteralClass("x-post-card__header", contentStyles.xPostHeader)}>
        <div  {...withLiteralClass("x-post-card__avatar", contentStyles.xPostAvatar)}>
          {(profile.nickname || "书").slice(0, 1)}
        </div>
        <div  {...withLiteralClass("x-post-card__identity", contentStyles.xPostIdentity)}>
          <div  {...withLiteralClass("x-post-card__title", contentStyles.xPostTitle)}>{profile.nickname || "—"}</div>
          <div  {...withLiteralClass("x-post-card__meta", contentStyles.xPostMeta)}>
            {profile.redId ? <span>小红书号 {profile.redId}</span> : null}
          </div>
        </div>
      </div>

      {profile.desc ? (
        <div  {...withLiteralClass("x-post-card__text", contentStyles.xPostText)}>{profile.desc}</div>
      ) : null}

      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, padding: "4px 0 8px", fontSize: 12 }}>
        <span>笔记 {formatNum(notes.length)}</span>
        <span>详情 {formatNum(noteDetails.length)}</span>
        {interactionCounts.follows != null && (
          <span>关注 {formatNum(interactionCounts.follows)}</span>
        )}
        {interactionCounts.fans != null && (
          <span>粉丝 {formatNum(interactionCounts.fans)}</span>
        )}
        {interactionCounts.likesAndCollects != null && (
          <span>赞藏 {formatNum(interactionCounts.likesAndCollects)}</span>
        )}
      </div>

      {analysis.totalNotes != null && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 12, padding: "0 0 8px", fontSize: 12, opacity: 0.8 }}>
          <span>分析笔记 {formatNum(analysis.totalNotes)}</span>
          {analysis.highestLikedNote && (
            <span>最高赞 {formatXhsTopNote(analysis.highestLikedNote)}</span>
          )}
          {analysis.highestCommentedNote && (
            <span>最多评论 {formatXhsTopNote(analysis.highestCommentedNote)}</span>
          )}
          {analysis.highestCollectedNote && (
            <span>最多收藏 {formatXhsTopNote(analysis.highestCollectedNote)}</span>
          )}
          {analysis.highestSharedNote && (
            <span>最多分享 {formatXhsTopNote(analysis.highestSharedNote)}</span>
          )}
        </div>
      )}

      {commentBuckets.length > 0 && (
        <div style={{ padding: "0 0 6px", fontSize: 12 }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>
            {t("xhs.commentTopics", "评论主题")}
          </div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {commentBuckets.map((b: any, i: number) => (
              <span
                key={b.label ?? `bucket-${i}`}
                style={{
                  background: "var(--bgSecondary, #f0f0f0)",
                  borderRadius: 4,
                  padding: "2px 8px",
                  fontSize: 11,
                }}
              >
                {b.label}
                {b.count != null ? ` (${b.count})` : ""}
              </span>
            ))}
          </div>
        </div>
      )}

      {topLikedComments.length > 0 && (
        <div style={{ padding: "0 0 6px", fontSize: 12 }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>
            {t("xhs.topComments", "热门评论")}
          </div>
          {topLikedComments.slice(0, 3).map((c: any, i: number) => (
            <div
              key={c.commentId ?? `comment-${i}`}
              style={{
                padding: "2px 0",
                opacity: 0.85,
                fontSize: 11,
              }}
            >
              ❤ {formatNum(c.likeCount)} — {c.content || ""}
            </div>
          ))}
        </div>
      )}

      {renderCollectionStatus()}
      {renderDiagnostic()}
      {renderNextSuggestedAction()}
    </div>
  );
};

const unwrapXPostResult = (rawData: any) => {
  if (!rawData) return null;
  if (typeof rawData.ok === "boolean") return rawData;
  if (rawData.rawData && typeof rawData.rawData.ok === "boolean") {
    return rawData.rawData;
  }
  return null;
};

const ReadXPostCard: React.FC<ToolProps> = ({ rawData, isError, t }) => {
  const result = unwrapXPostResult(rawData);
  const failed = isError || result?.ok === false;

  const handleCopy = async () => {
    const text =
      result?.ok && result.data?.text
        ? result.data.text
        : typeof rawData?.displayData === "string"
          ? rawData.displayData
          : "";
    if (!text) return;

    try {
      await navigator.clipboard.writeText(text);
      toast.success(t("common.copied", "已复制"));
    } catch {
      toast.error(t("common.copyFailed", "复制失败"));
    }
  };

  if (failed) {
    const message =
      result?.message ||
      rawData?.error ||
      rawData?.displayData ||
      t("xPost.failed", "读取 X 帖子失败");
    const code = result?.code;
    const nextStep = result?.nextStep;

    return (
      <div data-hook="messages-esc-t-content-block" {...withLiteralClass("t-content-block x-post-card is-error", contentStyles.contentBlock, contentStyles.xPost)}>
        <div  {...withLiteralClass("x-post-card__header", contentStyles.xPostHeader)}>
          <div  {...withLiteralClass("x-post-card__badge is-error", contentStyles.xPostBadge, contentStyles.xPostBadgeError)}>
            <LuTriangle size={15} aria-hidden="true" />
          </div>
          <div  {...withLiteralClass("x-post-card__identity", contentStyles.xPostIdentity)}>
            <div  {...withLiteralClass("x-post-card__title", contentStyles.xPostTitle)}>
              {t("xPost.failedTitle", "X 帖子读取失败")}
            </div>
            {code ? <div  {...withLiteralClass("x-post-card__meta", contentStyles.xPostMeta)}>{code}</div> : null}
          </div>
        </div>
        <div  {...withLiteralClass("x-post-card__text", contentStyles.xPostText)}>{String(message)}</div>
        {nextStep ? <div  {...withLiteralClass("x-post-card__hint", contentStyles.xPostHint)}>{nextStep}</div> : null}
      </div>
    );
  }

  if (!result?.ok || !result.data) return null;

  const post = result.data;
  const author = post.author || {};
  const handle = author.handle ? `@${author.handle}` : "";
  const displayName = author.displayName || handle || t("xPost.author", "X 用户");
  const backend = result.backend || post.sourceBackend;
  const rawUrl = typeof (post.url || rawData?.url) === "string" ? (post.url || rawData?.url).trim() : "";
  const url = (() => {
    if (!rawUrl) return "";
    try {
      const parsed = new URL(rawUrl);
      return parsed.protocol === "http:" || parsed.protocol === "https:" ? rawUrl : "";
    } catch {
      return "";
    }
  })();

  const handleOpen = () => {
    if (url) window.open(url, "_blank", "noopener,noreferrer");
  };

  return (
    <div data-hook="messages-esc-t-content-block" {...withLiteralClass("t-content-block x-post-card", contentStyles.contentBlock, contentStyles.xPost)}>
      <div  {...withLiteralClass("x-post-card__header", contentStyles.xPostHeader)}>
        <div  {...withLiteralClass("x-post-card__avatar", contentStyles.xPostAvatar)}>
          {(displayName || handle || "X").slice(0, 1).toUpperCase()}
        </div>
        <div  {...withLiteralClass("x-post-card__identity", contentStyles.xPostIdentity)}>
          <div  {...withLiteralClass("x-post-card__title", contentStyles.xPostTitle)}>{displayName}</div>
          <div  {...withLiteralClass("x-post-card__meta", contentStyles.xPostMeta)}>
            {handle}
            {backend ? <span>{backend}</span> : null}
          </div>
        </div>
        <div data-hook="messages-esc-x-post-actions" {...withLiteralClass("x-post-card__actions", contentStyles.xPostActions)}>
          <button
            type="button"
            data-hook="messages-esc-btn-tiny" className="btn-tiny"
            onClick={handleCopy}
            title={t("common.copy", "Copy")}
            aria-label={t("common.copy", "Copy")}
          >
            <LuCopy size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            data-hook="messages-esc-btn-tiny" className="btn-tiny"
            onClick={handleOpen}
            disabled={!url}
            title={t("common.open", "Open")}
            aria-label={t("common.open", "Open")}
          >
            <LuExternalLink size={13} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div  {...withLiteralClass("x-post-card__text", contentStyles.xPostText)}>{post.text}</div>
      {url ? (
        <div  {...withLiteralClass("x-post-card__footer", contentStyles.xPostFooter)}>
          <LuFileText size={12} aria-hidden="true" />
          <span>{url}</span>
        </div>
      ) : null}
    </div>
  );
};

const DeleteSpacesCard: React.FC<ToolProps> = ({ rawData, isError, t }) => {
  if (isError || !rawData) return null;

  const deletable = Array.isArray(rawData.deletable) ? rawData.deletable : [];
  const skipped = Array.isArray(rawData.skipped) ? rawData.skipped : [];
  const deletedSpaceIds = Array.isArray(rawData.deletedSpaceIds)
    ? rawData.deletedSpaceIds
    : [];
  const failures = Array.isArray(rawData.failures) ? rawData.failures : [];
  const isExecuted = deletedSpaceIds.length > 0 || failures.length > 0;
  const title = isExecuted
    ? `已删除 ${deletedSpaceIds.length} 个 Space`
    : `待确认删除 ${deletable.length} 个 Space`;

  return (
    <div data-hook="messages-esc-t-content-block" {...withLiteralClass(`t-content-block delete-spaces-card ${isExecuted ? "is-done" : "is-preview"}`, contentStyles.contentBlock, contentStyles.deleteCard)}>
      <div  {...withLiteralClass("delete-spaces-card__header", contentStyles.deleteHeader)}>
        <div {...withLiteralClass(`delete-spaces-card__badge ${isExecuted ? "is-done" : "is-warning"}`, contentStyles.deleteBadge)}>
          <LuTrash2 size={16} aria-hidden="true" />
        </div>
        <div  {...withLiteralClass("delete-spaces-card__title-wrap", contentStyles.deleteTitleWrap)}>
          <div  {...withLiteralClass("delete-spaces-card__title", contentStyles.deleteTitle)}>{title}</div>
          <div  {...withLiteralClass("delete-spaces-card__subtitle", contentStyles.deleteSubtitle)}>
            只删除 Space 壳和成员关系，不删除其中 doc/dialog/file
          </div>
        </div>
      </div>

      {!isExecuted && deletable.length > 0 ? (
        <div  {...withLiteralClass("delete-spaces-list", contentStyles.deleteList)}>
          {deletable.map((item: any) => (
            <div key={item.spaceId}  {...withLiteralClass("delete-spaces-row", contentStyles.deleteRow)}>
              <div  {...withLiteralClass("delete-spaces-row__main", contentStyles.deleteRowMain)}>
                <div  {...withLiteralClass("delete-spaces-row__name", contentStyles.deleteRowName)}>{item.name || item.spaceId}</div>
                <div  {...withLiteralClass("delete-spaces-row__id", contentStyles.deleteRowId)}>{item.spaceId}</div>
              </div>
              <div  {...withLiteralClass("delete-spaces-row__meta", contentStyles.deleteRowMeta)}>
                <span><LuUsers size={13} aria-hidden="true" />{item.memberCount ?? 0}</span>
                <span><LuDatabase size={13} aria-hidden="true" />{item.contentCount ?? 0}</span>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {isExecuted && deletedSpaceIds.length > 0 ? (
        <div {...withLiteralClass("delete-spaces-result-list", contentStyles.deleteResultList)}>
          {deletedSpaceIds.map((spaceId: string) => (
            <div key={spaceId} {...withLiteralClass("delete-spaces-result", contentStyles.deleteResult)}>
              <LuCheck size={14} aria-hidden="true" />
              <span>{spaceId}</span>
            </div>
          ))}
        </div>
      ) : null}

      {skipped.length > 0 ? (
        <div  {...withLiteralClass("delete-spaces-skipped", contentStyles.deleteSkipped)}>
          <div  {...withLiteralClass("delete-spaces-skipped__title", contentStyles.deleteSkippedTitle)}>已跳过 {skipped.length} 个</div>
          {skipped.map((item: any) => (
            <div key={`${item.spaceId}-${item.reason}`}  {...withLiteralClass("delete-spaces-skipped__item", contentStyles.deleteSkippedItem)}>
              <span>{item.name || item.spaceId || "未知 Space"}</span>
              <code>{item.reason}</code>
            </div>
          ))}
        </div>
      ) : null}

      {failures.length > 0 ? (
        <div  {...withLiteralClass("delete-spaces-failures", contentStyles.deleteFailures)}>
          {failures.map((item: any) => (
            <div key={item.dbKey}>{item.dbKey}: HTTP {item.status}</div>
          ))}
        </div>
      ) : null}
    </div>
  );
};

/**
 * Strip the `Skill "<name>" loaded inline. Follow its instructions.` prefix
 * from loadSkill tool content; returns the remaining skill body text.
 */
function extractLoadSkillBody(content: string): string {
  const trimmed = content.trim();
  const prefix =
    /^Skill\s+"[^"]*"\s+loaded inline\.?\s*Follow its instructions\.?\s*/;
  return trimmed.replace(prefix, "").trim();
}

/* --- Renderer Registry --- */

// 内部注册表，不对外导出：外部（含测试）统一走下面的 `toolRenderers` 别名，
// 避免同一对象出现两个公开导出面。
const RENDERERS: Record<string, React.FC<ToolProps>> = {
  createPage: ({ rawData, t, openPreview, navigateToPage }) => {
    const title =
      asOptionalTrimmedString(rawData.title) ??
      t("page.untitled", "Untitled Page");
    return (
      <div data-hook="messages-esc-t-inline-link" {...withLiteralClass("t-inline-link", contentStyles.tInlineLink)}>
        <button
          type="button"
          onClick={() => openPreview(rawData.id, title)}
          aria-label={title}
          style={{
            margin: 0,
            padding: 0,
            border: "none",
            background: "transparent",
            font: "inherit",
            color: "inherit",
            textAlign: "left",
            display: "inline-flex",
            alignItems: "center",
            gap: 10,
            flex: 1,
            minWidth: 0,
            cursor: "pointer",
            appearance: "none",
          }}
        >
          <LuFileText size={14} {...withLiteralClass("icon-success", contentStyles.iconSuccess)} aria-hidden="true" />
          <span {...withLiteralClass("u-font-bold u-truncate u-text-sm u-flex-1", contentStyles.truncate, contentStyles.boldText)}>{title}</span>
        </button>
        <button
          type="button"
          data-hook="messages-esc-btn-tiny" className="btn-tiny"
          onClick={() => navigateToPage(rawData.id)}
        >
          {t("common.open", "Open")}
        </button>
      </div>
    );
  },
  createDoc: ({ rawData, t, openPreview, navigateToPage }) => {
    const pageId = rawData.dbKey || rawData.id;
    const title =
      asOptionalTrimmedString(rawData.title) ??
      t("page.untitled", "Untitled Page");
    return (
      <div data-hook="messages-esc-t-inline-link" {...withLiteralClass("t-inline-link", contentStyles.tInlineLink)}>
        <button
          type="button"
          onClick={() => pageId && openPreview(pageId, title)}
          aria-label={title}
          disabled={!pageId}
          style={{
            margin: 0,
            padding: 0,
            border: "none",
            background: "transparent",
            font: "inherit",
            color: "inherit",
            textAlign: "left",
            display: "inline-flex",
            alignItems: "center",
            gap: 10,
            flex: 1,
            minWidth: 0,
            cursor: pageId ? "pointer" : "default",
            appearance: "none",
          }}
        >
          <LuFileText size={14} {...withLiteralClass("icon-success", contentStyles.iconSuccess)} aria-hidden="true" />
          <span {...withLiteralClass("u-font-bold u-truncate u-text-sm u-flex-1", contentStyles.truncate, contentStyles.boldText)}>{title}</span>
        </button>
        <button
          type="button"
          data-hook="messages-esc-btn-tiny" className="btn-tiny"
          onClick={() => pageId && navigateToPage(pageId)}
          disabled={!pageId}
        >
          {t("common.open", "Open")}
        </button>
      </div>
    );
  },
  createTable: ({ rawData, t, navigateToPage }) => {
    const title =
      rawData.displayName || t("table.untitled", "Untitled Table");
    return (
      <button
        type="button"
        data-hook="messages-esc-t-card-link"
         {...withLiteralClass("t-card-link", contentStyles.tCardLink)}
        onClick={() => rawData.dbKey && navigateToPage(rawData.dbKey)}
        disabled={!rawData.dbKey}
        style={{
          width: "100%",
          margin: 0,
          font: "inherit",
          color: "inherit",
          textAlign: "left",
          appearance: "none",
        }}
      >
        <div  {...withLiteralClass("icon-badge info", contentStyles.iconBadge, contentStyles.iconBadgeInfo)}>
          <LuTable size={18} aria-hidden="true" />
        </div>
        <div {...withLiteralClass("u-flex-1 u-min-w-0", contentStyles.flex1Min0)}>
          <div {...withLiteralClass("u-font-bold u-truncate u-text-sm", contentStyles.truncate, contentStyles.boldText)}>{title}</div>
          <div {...withLiteralClass("u-text-xs u-dim u-font-mono", contentStyles.monoDim)}>
            ID: {rawData.tableId}
          </div>
        </div>
        <LuExternalLink size={16} {...withLiteralClass("u-dim", contentStyles.dimText)} aria-hidden="true" />
      </button>
    );
  },
  addTableRow: ({ rawData, isError, t }) => {
    if (isError || !rawData) return null;
    const rowId = rawData.rowId || rawData.dbKey?.split("-").pop() || "";
    const values = rawData.values || {};
    const hasValues = Object.keys(values).length > 0;
    return (
      <div  {...withLiteralClass("t-row-added", contentStyles.tRowAdded)}>
        <LuTable size={13} {...withLiteralClass("u-dim", contentStyles.dimText)} aria-hidden="true" />
        <span {...withLiteralClass("u-text-xs u-dim", contentStyles.dimText)}>
          {t("table.rowAdded", "已添加一行")}
          {rowId && <span {...withLiteralClass("u-font-mono", contentStyles.monoDim)} style={{ marginLeft: 6, opacity: 0.5 }}>#{rowId.slice(-6)}</span>}
        </span>
        {hasValues && (
          <span {...withLiteralClass("u-text-xs u-dim", contentStyles.dimText)} style={{ marginLeft: 4 }}>
            — {Object.entries(values).map(([k, v]) => `${k}: ${v}`).join(", ")}
          </span>
        )}
      </div>
    );
  },
  prepareAgentDraft: (props) => <PrepareAgentDraftToolCard {...props} />,
  createAgent: (props) => <CreateAgentToolCard {...props} />,
  updateSelf: (props) => <UpdateAgentToolCard {...props} />,
  updateAgent: (props) => <UpdateAgentToolCard {...props} />,
  appDeploy: (props) => <AppDeployCard {...props} />,
  createHtmlArtifact: (props) => <HtmlArtifactResultCard toolName="createHtmlArtifact" {...props} />,
  readHtmlArtifact: (props) => <HtmlArtifactResultCard toolName="readHtmlArtifact" {...props} />,
  updateHtmlArtifact: (props) => <HtmlArtifactResultCard toolName="updateHtmlArtifact" {...props} />,
  geminiFlashImage: (props) => <GeminiGallery {...props} />,
  openAIGptImage: (props) => <GeminiGallery {...props} />,
  openAIGptImageGenerate: (props) => <GeminiGallery {...props} />,
  chatgptWebImageGenerate: (props) => <GeminiGallery {...props} />,
  openAIGptImageEdit: (props) => <GeminiGallery {...props} />,
  mediaJobTool: (props) => <MediaJobToolCard {...props} />,
  transcribe: (props) => <MediaStepCard toolName="transcribe" {...props} />,
  translate: (props) => <MediaStepCard toolName="translate" {...props} />,
  exportDocument: (props) => <MediaStepCard toolName="exportDocument" {...props} />,
  readArtifact: (props) => <MediaStepCard toolName="readArtifact" {...props} />,
  read_x_post: (props) => <ReadXPostCard {...props} />,
  read_xhs_profile: (props) => <ReadXhsProfileCard {...props} />,
  deleteSpaces: (props) => <DeleteSpacesCard {...props} />,
  loadSkill: ({ rawData, toolArgs }) => {
    const content = typeof rawData === "string" ? rawData : "";
    // Not-found results are plain-text strings sharing the minimal common
    // prefix `Skill "<name>" not found` across all three producers: the
    // executor (packages/agent-runtime/noloWorkspaceTools.ts
    // formatUnknownSkillMessage) appends " in this workspace's skill
    // directories (...)", while the platform (packages/ai/tools/loadSkillTool.ts)
    // and server (noloWorkspaceServerTools.ts) append ". Available skills: ...".
    // The success wording is "loaded inline", which never matches. The
    // renderer must not show the green-check "loaded inline" success state
    // for not-found — it must render a failure surface.
    const notFoundMatch = content.match(/^Skill\s+"([^"]*)"\s+not found/);
    const isNotFound = Boolean(notFoundMatch);
    if (isNotFound) {
      const failedName = notFoundMatch?.[1] ?? "";
      // The available-skills list follows the header line; surface it so the
      // user/agent can pick a real name. Reuse the existing failure coloring
      // (icon-error) without inventing new CSS.
      const lines = content.split(/\n+/).filter(Boolean);
      const availableLine = lines.find((line) =>
        line.startsWith("Available skills:"),
      );
      const noneLine = lines.find((line) =>
        line.startsWith("No skills were discovered"),
      );
      return (
        <div  {...withLiteralClass("load-skill-card", contentStyles.loadSkillCard)}>
          <div  {...withLiteralClass("load-skill-line", contentStyles.loadSkillLine)}>
            <LuShieldAlert size={13} {...withLiteralClass("icon-error", contentStyles.iconError)} aria-hidden="true" />
            <span>
              {failedName
                ? `Skill "${failedName}" not found`
                : "Skill not found"}
            </span>
          </div>
          {availableLine ? (
            <div {...withLiteralClass("u-text-xs u-dim", contentStyles.dimText)}>
              {availableLine}
            </div>
          ) : noneLine ? (
            <div {...withLiteralClass("u-text-xs u-dim", contentStyles.dimText)}>{noneLine}</div>
          ) : null}
        </div>
      );
    }
    const name =
      asOptionalTrimmedString(toolArgs?.name) ??
      content.match(/^Skill\s+"([^"]*)"\s+loaded inline/)?.[1] ??
      "";
    const body = extractLoadSkillBody(content);
    return (
      <div  {...withLiteralClass("load-skill-card", contentStyles.loadSkillCard)}>
        <div  {...withLiteralClass("load-skill-line", contentStyles.loadSkillLine)}>
          <LuCheck size={13} {...withLiteralClass("icon-success", contentStyles.iconSuccess)} aria-hidden="true" />
          <span>
            {name ? `Skill "${name}" loaded inline` : "Skill loaded inline"}
          </span>
        </div>
        {body ? (
          <CollapsibleToolText text={body}  {...withLiteralClass("code-dump", contentStyles.codeDump)} />
        ) : null}
      </div>
    );
  },

  // 代码相关工具
  globFiles: (props) => <SearchViewer {...props} />,
  glob_files: (props) => <SearchViewer {...props} />,
  grep: (props) => <SearchViewer {...props} />,
  searchWorkspace: (props) => <SearchViewer {...props} />,
  readFile: (props) => <CodePreviewViewer {...props} />,
  applyLineEdits: (props) =>
    props.rawData?.previewOnly ? (
      <ApplyLineEditsPreviewViewer {...props} />
    ) : (
      <CodeChangeViewer {...props} />
    ),
  writeFile: (props) =>
    props.rawData?.applied === false && props.rawData?.conflict ? (
      <WriteFileConflictViewer {...props} />
    ) : (
      <CodeChangeViewer {...props} />
    ),
  exec_shell: (props) => <ExecShellViewer {...props} />,
  execShell: (props) => <ExecShellViewer {...props} />,
  fetchWebpage: (props) => <FetchViewer {...props} />,
  fetch_webpage: (props) => <FetchViewer {...props} />,
};

export const toolRenderers = RENDERERS;

type ToolName = keyof typeof RENDERERS;

interface ToolMessageContentProps extends ToolProps {
  toolName?: ToolName;
}

const parseToolRawData = (rawData: unknown) => {
  if (typeof rawData !== "string") return rawData;
  try {
    return JSON.parse(rawData);
  } catch {
    return rawData;
  }
};

/** Fallback dump: stringify once, mount only a preview until expand. */
const LazyJsonDump: React.FC<{ data: unknown }> = ({ data }) => {
  const json = useMemo(() => {
    if (typeof data === "string") return data;
    try {
      return JSON.stringify(data, null, 2);
    } catch {
      return String(data);
    }
  }, [data]);

  return <CollapsibleToolText text={json}  {...withLiteralClass("code-dump", contentStyles.codeDump)} />;
};

const ToolMessageContent: React.FC<ToolMessageContentProps> = (props) => {
  const Component = props.toolName ? RENDERERS[props.toolName] : null;
  // Only normalize once; skip JSON.stringify when a specialized renderer exists.
  const normalizedRawData = useMemo(
    () => parseToolRawData(props.rawData),
    [props.rawData]
  );

  return (
    <div  {...withLiteralClass("t-content-root", contentStyles.contentRoot)}>
      {normalizedRawData?.error === "knowledge_capture_requires_confirmation" && normalizedRawData?.preview ? (
        <section aria-label="待确认保存内容">
          <strong>待确认：{normalizedRawData.operation}</strong>
          <p>目标空间：{normalizedRawData.preview.spaceId || "无空间（私人内容）"}</p>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxWidth: "100%" }}>
            {JSON.stringify(normalizedRawData.preview, null, 2)}
          </pre>
        </section>
      ) : Component ? (
        <Component {...props} rawData={normalizedRawData} />
      ) : (
        <LazyJsonDump data={normalizedRawData} />
      )}
    </div>
  );
};

export default ToolMessageContent;

/* --- Styles (Cleaned up ALE specific styles) --- */
