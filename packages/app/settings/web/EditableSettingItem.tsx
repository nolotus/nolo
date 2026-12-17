import React, { useEffect, useId, useState } from "react";
import { useTranslation } from "app/i18n/react";
import { Check as LuCheck, Pencil as LuPencil, X as LuX } from "lucide-react";

export type EditableSettingItemProps = {
  icon: React.ReactNode;
  label: string;
  value?: string;
  onSave: (newValue: string) => Promise<void>;
  placeholder?: string;
  /** 只用于非编辑态的展示文案（如空值显示默认提示），不进入输入框 */
  displayValue?: string;
  /** 常显说明（解释留空/默认的含义），编辑态也显示 */
  hint?: string;
  /** 返回错误文案时不提交、保持编辑态，并把文案显示在输入框下方 */
  validate?: (raw: string) => string | null;
  /** 其它保存请求进行中时禁用本行，避免并发整份快照互覆盖 */
  disabled?: boolean;
};

/**
 * 独立叶子可编辑设置行组件，供懒加载设置页（UserProfile / EmailPreferences）共享，
 * 避免两个设置页之间产生静态交叉依赖。
 */
export const EditableSettingItem: React.FC<EditableSettingItemProps> = ({
  icon,
  label,
  value,
  onSave,
  placeholder,
  displayValue,
  hint,
  validate,
  disabled = false,
}) => {
  const { t } = useTranslation();
  const fieldId = useId();
  const errorId = `${fieldId}-error`;
  const hintId = `${fieldId}-hint`;
  const [isEditing, setIsEditing] = useState(false);
  const [tempValue, setTempValue] = useState(value || "");
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const describedBy =
    [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(" ") || undefined;

  useEffect(() => {
    setTempValue(value || "");
  }, [value]);

  const handleSave = async () => {
    if (tempValue === (value || "")) {
      setIsEditing(false);
      setError(null);
      return;
    }
    const validationError = validate ? validate(tempValue) : null;
    if (validationError) {
      setError(validationError);
      return;
    }
    setError(null);
    setIsSaving(true);
    try {
      await onSave(tempValue);
      setIsEditing(false);
    } catch {
      // onSave 内部已 toast 反馈；保持编辑态避免用户输入被吞掉
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="profile-item">
      <div className="profile-item-main">
        <div className="profile-item-icon">{icon}</div>
        <div className="profile-item-content">
          <span className="profile-item-label">{label}</span>
          {isEditing ? (
            <>
              <input
                autoFocus
                id={fieldId}
                className="profile-item-input"
                value={tempValue}
                onChange={(e) => {
                  setTempValue(e.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={(e) => e.key === "Enter" && handleSave()}
                placeholder={placeholder}
                disabled={isSaving || disabled}
                aria-invalid={error ? true : undefined}
                aria-describedby={describedBy}
              />
              {error && (
                <span
                  id={errorId}
                  className="profile-item-subtext media-allowance-error"
                  role="alert"
                >
                  {error}
                </span>
              )}
              {hint && (
                <span id={hintId} className="profile-item-subtext">
                  {hint}
                </span>
              )}
            </>
          ) : (
            <>
              <span className="profile-item-value">
                {displayValue ?? (value || placeholder || t("userProfile.profileItem.notSet", "未设置"))}
              </span>
              {hint && (
                <span id={hintId} className="profile-item-subtext">
                  {hint}
                </span>
              )}
            </>
          )}
        </div>
      </div>
      <div className="profile-item-actions">
        {isEditing ? (
          <>
            <button
              type="button"
              className="action-btn save"
              onClick={handleSave}
              disabled={isSaving || disabled}
              title={t("userProfile.profileItem.save", "保存")}
              aria-label={t("userProfile.profileItem.save", "保存")}
            >
              {isSaving ? (
                <div className="spinner-small" aria-hidden="true" />
              ) : (
                <LuCheck size={18} aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              className="action-btn cancel"
              onClick={() => {
                setIsEditing(false);
                setTempValue(value || "");
                setError(null);
              }}
              disabled={isSaving || disabled}
              title={t("userProfile.profileItem.cancel", "取消")}
              aria-label={t("userProfile.profileItem.cancel", "取消")}
            >
              <LuX size={18} aria-hidden="true" />
            </button>
          </>
        ) : (
          <button
            type="button"
            className="action-btn"
            onClick={() => setIsEditing(true)}
            disabled={disabled}
            title={t("userProfile.profileItem.edit", "编辑")}
            aria-label={t("userProfile.profileItem.edit", "编辑")}
          >
            <LuPencil size={18} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
};
