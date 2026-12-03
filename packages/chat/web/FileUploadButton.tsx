// chat/web/MessageInput/FileUploadButton.tsx
import React, { useRef } from "react";
import { useTranslation } from "app/i18n/react";
import { Plus as LuPlus, Upload as LuUpload } from "lucide-react";

export interface FileUploadButtonProps {
  /** "round"：胶囊输入框最左的圆形 + 按钮（附件选择逻辑不变）。 */
  variant?: "default" | "round";
  /** 文件选中后回调 */
  onFilesSelected: (files: FileList | null) => void;
  /** 是否禁用 */
  disabled?: boolean;
  /** 接受的文件类型 - 不传则使用默认 */
  accept?: string;
  /** 是否支持多选 */
  multiple?: boolean;
}

/** 图片类 */
const ACCEPT_IMAGE = ["image/*"];

/** 音视频 MIME 通配（覆盖系统 picker 里按 MIME 过滤音频/视频的场景） */
const ACCEPT_MEDIA_MIME = ["audio/*", "video/*"];

/**
 * 音视频扩展名。
 * 与 app/utils/fileUtils.ts 的 MEDIA_EXTENSION_RE / isMediaFile 对齐：
 * 只列实际能解析的媒体后缀，不加 zip/apk 等非媒体格式。
 */
const ACCEPT_MEDIA_EXTENSIONS = [
  ".aac",
  ".avi",
  ".flac",
  ".m4a",
  ".m4v",
  ".mkv",
  ".mov",
  ".mp3",
  ".mp4",
  ".mpeg",
  ".mpg",
  ".ogg",
  ".wav",
  ".weba",
  ".webm",
];

/** Excel / 表格类 */
const ACCEPT_EXCEL = [".xlsx", ".xls", ".csv", ".ods", ".xlsm", ".xlsb"];

/** 文档类（非纯文本） */
const ACCEPT_DOC = [".docx", ".pdf"];

/** 纯文本扩展名（与 fileProcessor 的 PLAIN_TEXT_EXTENSIONS 基本对齐） */
const ACCEPT_PLAIN_TEXT_EXTENSIONS = [
  ".txt",
  ".md",
  ".mdx",
  ".log",
  ".ini",
  ".cfg",
  ".yaml",
  ".yml",
  ".env",
  ".toml",
  ".xml",
  ".html",
  ".htm",
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".css",
  ".scss",
  ".less",
];

/** 纯文本/代码类 MIME */
const ACCEPT_PLAIN_TEXT_MIME = [
  "text/plain",
  "text/markdown",
  "text/x-yaml",
  "application/x-yaml",
  "text/xml",
  "application/xml",
  "text/html",
  "application/javascript",
  "text/javascript",
  "text/css",
];

/** JSON 类（扩展名 + 常见 MIME） */
const ACCEPT_JSON = [
  ".json",
  "application/json",
  "application/ld+json",
  "application/jsonl",
];

/**
 * 默认允许的文件类型。
 * 导出以便测试对真实渲染出的 input[accept] 做断言，也方便调用方复用。
 */
export const DEFAULT_ACCEPT = [
  ...ACCEPT_IMAGE,
  ...ACCEPT_MEDIA_MIME,
  ...ACCEPT_MEDIA_EXTENSIONS,
  ...ACCEPT_EXCEL,
  ...ACCEPT_DOC,
  ...ACCEPT_PLAIN_TEXT_EXTENSIONS,
  ...ACCEPT_PLAIN_TEXT_MIME,
  ...ACCEPT_JSON,
].join(",");

/** 按钮样式：提升到组件外，方便维护与复用 */
const FILE_UPLOAD_BUTTON_STYLES = `
.upload-button--round {
  width: 32px;
  height: 32px;
  min-width: 32px;
  border-radius: 999px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

  .upload-button {
    --button-size: 36px;
    width: var(--button-size);
    height: var(--button-size);
    border-radius: 50%; /* 圆形按钮 */
    border: 1px solid transparent;
    display: flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    color: var(--textSecondary);
    cursor: pointer;
    transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
    flex-shrink: 0;
    box-shadow: none;
  }

  .upload-button:disabled {
    opacity: 0.4;
    cursor: not-allowed;
    pointer-events: none;
  }

  .upload-button:hover:not(:disabled) {
    background: var(--surfaceInteractiveHover, var(--backgroundHover, rgba(0, 0, 0, 0.05)));
    color: var(--primary);
    border-color: transparent;
    transform: none;
    box-shadow: none;
  }

  .upload-button:active:not(:disabled) {
    transform: scale(0.96);
  }

  .upload-button:focus-visible {
    outline: none;
    box-shadow: 
      0 0 0 2px var(--background),
      0 0 0 4px var(--primary);
  }

  .upload-button:focus:not(:focus-visible) {
    outline: none;
  }

  /* 移动端调整：保持 40px 合理触控热区 */
  @media (max-width: 768px) {
    .upload-button { --button-size: 40px; }
  }
`;

const FileUploadButton: React.FC<FileUploadButtonProps> = ({
  onFilesSelected,
  disabled = false,
  accept = DEFAULT_ACCEPT,
  multiple = true,
  variant = "default",
}) => {
  const { t } = useTranslation("chat");
  const inputRef = useRef<HTMLInputElement | null>(null);

  const handleButtonClick = () => {
    if (!disabled) {
      inputRef.current?.click();
    }
  };

  const handleInputChange: React.ChangeEventHandler<HTMLInputElement> = (e) => {
    onFilesSelected(e.target.files);
    // 重置，以便重复选同一个文件也能触发 onChange
    e.target.value = "";
  };

  return (
    <>
      {/* 样式仍然随组件一起加载，但已抽离成常量更易维护 */}
      <style data-name="file-upload-button" precedence="medium">
        {FILE_UPLOAD_BUTTON_STYLES}
      </style>

      <button
        type="button"
        className={variant === "round" ? "upload-button upload-button--round" : "upload-button"}
        onClick={handleButtonClick}
        title={t("uploadFile", "上传文件")}
        aria-label={t("uploadFile", "上传文件")}
        disabled={disabled}
      >
        {variant === "round" ? (
          <LuPlus size={18} aria-hidden="true" />
        ) : (
          <LuUpload size={20} aria-hidden="true" />
        )}
      </button>

      <input
        ref={inputRef}
        type="file"
        hidden
        accept={accept}
        multiple={multiple}
        disabled={disabled}
        onChange={handleInputChange}
      />
    </>
  );
};

export default FileUploadButton;
