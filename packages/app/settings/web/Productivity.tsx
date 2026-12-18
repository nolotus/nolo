import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  HotkeysProvider,
  useCustomHotkeys,
  useHotkeyRecorder,
  type Hotkey,
  type HotkeyRecorderValidationContext,
} from "@tanstack/react-hotkeys";
import {
  Keyboard as LuKeyboard,
  RotateCcw as LuRotateCcw,
  Slash as LuSlash,
} from "lucide-react";
import { useTranslation } from "app/i18n/react";
import { toast } from "app/utils/toast";
import {
  APP_HOTKEY_BY_ID,
  APP_HOTKEY_CATALOG,
  isAppHotkeyId,
  isCustomHotkeyModified,
  resolveEffectiveHotkeyBinding,
  type AppHotkeyId,
  type CustomHotkeysRecord,
  type HotkeyGroupId,
  type SendKeyMode,
} from "app/settings/appHotkeysContract";
import {
  setCheatSheetOpen,
  useExclusiveEscapeOverlay,
} from "app/settings/hotkeyRuntimeBridge";
import {
  fromTanstackCustomHotkeys,
  noloAppHotkeys,
  toTanstackCustomHotkeys,
} from "app/settings/noloTanstackHotkeys";
import {
  useCustomHotkeysPreference,
  useHotkeyHintsEnabled,
  useSendKeyMode,
  useSuspendCharacterKeysPreference,
  useUserPreferencesActions,
} from "app/settings/userPreferencesStore";
import Kbd from "render/web/ui/Kbd";
import "./Productivity.css";

const SettingSection: React.FC<{
  title: string;
  description: string;
  children: React.ReactNode;
}> = ({ title, description, children }) => (
  <section className="setting-section">
    <div className="section-header">
      <h2 className="section-title">{title}</h2>
      <p className="section-description">{description}</p>
    </div>
    <div className="section-content">{children}</div>
  </section>
);

const GROUP_ORDER: readonly HotkeyGroupId[] = [
  "navigation",
  "chat",
  "document",
  "sequences",
];

function ShortcutsEditorBody({
  customHotkeys,
  sendKeyMode,
}: {
  customHotkeys: CustomHotkeysRecord;
  sendKeyMode: SendKeyMode;
}) {
  const { t } = useTranslation();
  const {
    setCustomHotkey,
    resetCustomHotkey,
    resetCustomHotkeys,
    findConflicts,
  } = useCustomHotkeys();
  const [editingId, setEditingId] = useState<AppHotkeyId | null>(null);
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);
  const editingIdRef = useRef<AppHotkeyId | null>(null);
  editingIdRef.current = editingId;

  const editingEntry = editingId ? APP_HOTKEY_BY_ID[editingId] : null;
  const maxSteps: number = editingEntry?.group === "sequences" ? 2 : 1;

  const resolveHotkeyLabel = useCallback(
    (id: string) => {
      if (isAppHotkeyId(id)) {
        const def = APP_HOTKEY_BY_ID[id];
        return t(def.labelKey, def.defaultLabel);
      }
      return id;
    },
    [t],
  );

  const recorder = useHotkeyRecorder({
    maxSteps,
    ignoreInputs: false,
    validate: (hotkey: Hotkey, context: HotkeyRecorderValidationContext) => {
      const targetId = editingIdRef.current;
      if (!targetId) return false;
      const conflicts = findConflicts(targetId, hotkey, context);
      if (conflicts.length > 0) {
        const conflictName = resolveHotkeyLabel(conflicts[0]!.id);
        const msg = t("settings.productivity.shortcuts.conflictWith", {
          defaultValue: `与「${conflictName}」快捷键冲突`,
          name: conflictName,
        });
        setConflictMessage(msg);
        return msg;
      }
      setConflictMessage(null);
      return true;
    },
    onReject: (rejection) => {
      // HotkeyRecorder.commit() only clears `steps` automatically when `maxSteps === 1`.
      // On a rejected multi-step sequence commit, restart cleanly so retry starts at step 1.
      if (
        maxSteps > 1 &&
        (rejection.reason === "validation" || rejection.reason === "conflict")
      ) {
        queueMicrotask(() => {
          if (editingIdRef.current) {
            recorder.stopRecording();
            recorder.startRecording();
          }
        });
      }
    },
    onRecord: (hotkey: Hotkey, context: HotkeyRecorderValidationContext) => {
      const targetId = editingIdRef.current;
      if (!targetId) return;
      const conflicts = setCustomHotkey(targetId, hotkey, context);
      if (conflicts.length > 0) {
        const conflictName = resolveHotkeyLabel(conflicts[0]!.id);
        setConflictMessage(
          t("settings.productivity.shortcuts.conflictWith", {
            defaultValue: `与「${conflictName}」快捷键冲突`,
            name: conflictName,
          }),
        );
        return;
      }
      setEditingId(null);
      setConflictMessage(null);
      toast.success(
        t("settings.productivity.shortcuts.updated", "快捷键已更新"),
      );
    },
    onClear: () => {
      const targetId = editingIdRef.current;
      if (!targetId) return;
      setCustomHotkey(targetId, null);
      setEditingId(null);
      setConflictMessage(null);
      toast.success(
        t("settings.productivity.shortcuts.cleared", "快捷键已禁用"),
      );
    },
    onCancel: () => {
      setEditingId(null);
      setConflictMessage(null);
    },
  });

  // Start/reset recording after useHotkeyRecorder's layout effect syncs `maxSteps`,
  // guaranteeing switching rows mid-sequence never leaks partial steps onto the new row.
  useEffect(() => {
    recorder.stopRecording();
    if (editingId) {
      recorder.startRecording();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingId]);

  // Suspend global app hotkeys while actively recording a replacement binding.
  useExclusiveEscapeOverlay(
    "productivity-hotkey-recorder",
    editingId !== null,
    () => {
      recorder.stopRecording();
      setEditingId(null);
      setConflictMessage(null);
    },
  );

  const handleStartEditing = (id: AppHotkeyId) => {
    setConflictMessage(null);
    if (editingId === id && recorder.isRecording) {
      recorder.stopRecording();
      setEditingId(null);
      return;
    }
    recorder.stopRecording();
    setEditingId(id);
  };

  const hasAnyCustom = Object.keys(customHotkeys).length > 0;

  const groupLabels: Record<HotkeyGroupId, string> = {
    navigation: t(
      "settings.productivity.shortcuts.groups.navigation",
      "全局与导航",
    ),
    chat: t("settings.productivity.shortcuts.groups.chat", "对话与 AI"),
    document: t("settings.productivity.shortcuts.groups.document", "文档编辑"),
    sequences: t(
      "settings.productivity.shortcuts.groups.sequences",
      "双键极速跳转",
    ),
  };

  return (
    <div>
      <div className="productivity-shortcuts-toolbar">
        <button
          type="button"
          className="productivity-btn"
          data-testid="open-shortcuts-cheat-sheet"
          onClick={() => setCheatSheetOpen(true)}
        >
          <LuKeyboard size={13} aria-hidden="true" />
          <span>
            {t(
              "settings.productivity.shortcuts.openCheatSheet",
              "打开速查面板",
            )}
          </span>
        </button>
        <button
          type="button"
          className="productivity-btn"
          data-testid="reset-all-hotkeys"
          disabled={!hasAnyCustom}
          onClick={() => {
            recorder.stopRecording();
            setEditingId(null);
            setConflictMessage(null);
            resetCustomHotkeys();
            toast.success(
              t(
                "settings.productivity.shortcuts.resetAllSuccess",
                "已恢复全部默认快捷键",
              ),
            );
          }}
        >
          <LuRotateCcw size={13} aria-hidden="true" />
          <span>
            {t("settings.productivity.shortcuts.resetAll", "全部恢复默认")}
          </span>
        </button>
      </div>

      <div className="productivity-group-stack">
        {GROUP_ORDER.map((groupId) => {
          const entries = APP_HOTKEY_CATALOG.filter(
            (item) => item.group === groupId,
          );
          return (
            <div key={groupId} className="productivity-group">
              <h3 className="productivity-group__title">
                {groupLabels[groupId]}
              </h3>
              <ul className="shortcut-list">
                {groupId === "chat" && (
                  <li
                    className="shortcut-item productivity-shortcut-row"
                    data-testid="shortcut-row-send-message"
                  >
                    <div className="productivity-shortcut-row__left">
                      <span className="shortcut-action">
                        {t(
                          "settings.productivity.shortcuts.sendMessage",
                          "发送消息",
                        )}
                      </span>
                    </div>
                    <div className="productivity-shortcut-row__right">
                      <Kbd
                        shortcut={
                          sendKeyMode === "mod+enter" ? "Mod+Enter" : "Enter"
                        }
                      />
                    </div>
                  </li>
                )}

                {entries.map((entry) => {
                  const isRowRecording =
                    editingId === entry.id && recorder.isRecording;
                  const effective = resolveEffectiveHotkeyBinding(
                    entry.id,
                    customHotkeys,
                  );
                  const isModified = isCustomHotkeyModified(
                    entry.id,
                    customHotkeys,
                  );

                  return (
                    <li
                      key={entry.id}
                      data-testid={`shortcut-row-${entry.id}`}
                      className={`shortcut-item productivity-shortcut-row${
                        isRowRecording ? " is-recording" : ""
                      }`}
                    >
                      <div className="productivity-shortcut-row__left">
                        <span className="shortcut-action">
                          {t(entry.labelKey, entry.defaultLabel)}
                        </span>
                        {isModified ? (
                          <span className="productivity-shortcut-row__badge">
                            {t(
                              "settings.productivity.shortcuts.customBadge",
                              "已自定义",
                            )}
                          </span>
                        ) : !entry.customizable ? (
                          <span className="productivity-shortcut-row__badge productivity-shortcut-row__badge--muted">
                            {t(
                              "settings.productivity.shortcuts.lockedBadge",
                              "系统固定",
                            )}
                          </span>
                        ) : null}
                      </div>

                      <div className="productivity-shortcut-row__right">
                        {isRowRecording ? (
                          recorder.steps.length > 0 ? (
                            <Kbd shortcut={recorder.steps} />
                          ) : (
                            <span className="productivity-recording-prompt">
                              {entry.group === "sequences"
                                ? t(
                                    "settings.productivity.shortcuts.pressSequence",
                                    "请依次按下两个按键（Esc 取消，Backspace 禁用）…",
                                  )
                                : t(
                                    "settings.productivity.shortcuts.pressChord",
                                    "请按下组合键（Esc 取消，Backspace 禁用）…",
                                  )}
                            </span>
                          )
                        ) : effective ? (
                          <Kbd shortcut={effective} />
                        ) : (
                          <span className="productivity-unbound-text">
                            {t(
                              "settings.productivity.shortcuts.none",
                              "已禁用",
                            )}
                          </span>
                        )}

                        {entry.customizable ? (
                          <>
                            <button
                              type="button"
                              className="productivity-btn"
                              data-testid={`record-hotkey-${entry.id}`}
                              onClick={() => handleStartEditing(entry.id)}
                              title={t(
                                "settings.productivity.shortcuts.clickToRecord",
                                "点击修改快捷键",
                              )}
                            >
                              {isRowRecording
                                ? t("common:cancel", "取消")
                                : t("common:edit", "修改")}
                            </button>

                            {effective !== null && !isRowRecording ? (
                              <button
                                type="button"
                                className="productivity-btn productivity-btn--ghost"
                                data-testid={`clear-hotkey-${entry.id}`}
                                title={t(
                                  "settings.productivity.shortcuts.clear",
                                  "禁用快捷键",
                                )}
                                aria-label={t(
                                  "settings.productivity.shortcuts.clear",
                                  "禁用快捷键",
                                )}
                                onClick={() => {
                                  setCustomHotkey(entry.id, null);
                                  toast.success(
                                    t(
                                      "settings.productivity.shortcuts.cleared",
                                      "快捷键已禁用",
                                    ),
                                  );
                                }}
                              >
                                <LuSlash size={13} aria-hidden="true" />
                              </button>
                            ) : null}

                            {isModified && !isRowRecording ? (
                              <button
                                type="button"
                                className="productivity-btn productivity-btn--ghost"
                                data-testid={`reset-hotkey-${entry.id}`}
                                title={t(
                                  "settings.productivity.shortcuts.reset",
                                  "重置为默认",
                                )}
                                aria-label={t(
                                  "settings.productivity.shortcuts.reset",
                                  "重置为默认",
                                )}
                                onClick={() => {
                                  resetCustomHotkey(entry.id);
                                  toast.success(
                                    t(
                                      "settings.productivity.shortcuts.resetSuccess",
                                      "快捷键已重置",
                                    ),
                                  );
                                }}
                              >
                                <LuRotateCcw size={13} aria-hidden="true" />
                              </button>
                            ) : null}
                          </>
                        ) : null}
                      </div>

                      {isRowRecording && conflictMessage ? (
                        <p className="productivity-conflict-alert" role="alert">
                          {conflictMessage}
                        </p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>
    </div>
  );
}

const Productivity: React.FC = () => {
  const { t } = useTranslation();
  const preferences = useUserPreferencesActions();
  const sendKeyMode = useSendKeyMode();
  const customHotkeys = useCustomHotkeysPreference();
  const hotkeyHintsEnabled = useHotkeyHintsEnabled();
  const suspendCharacterKeys = useSuspendCharacterKeysPreference();

  const tanstackCustomHotkeys = useMemo(
    () => toTanstackCustomHotkeys(customHotkeys),
    [customHotkeys],
  );

  const handleCustomHotkeysChange = useCallback(
    (nextCustom: Parameters<typeof fromTanstackCustomHotkeys>[0]) => {
      const normalized = fromTanstackCustomHotkeys(nextCustom);
      void preferences.setCustomHotkeys(normalized).catch(() => {});
    },
    [preferences],
  );

  const handleSendModeSelect = (mode: SendKeyMode) => {
    if (mode === sendKeyMode) return;
    void preferences.setSendKeyMode(mode).catch(() => {});
  };

  return (
    <div className="productivity-page">
      <h1 className="page-title">
        {t("settings.productivity.title", "效率设置")}
      </h1>

      <SettingSection
        title={t(
          "settings.productivity.shortcuts.preferencesTitle",
          "发送与按键提示",
        )}
        description={t(
          "settings.productivity.shortcuts.preferencesDescription",
          "调整聊天输入框的回车发送行为、长按修饰键提示与无障碍单键控制。",
        )}
      >
        <div className="productivity-pref-stack">
          <div
            className="productivity-send-modes"
            role="radiogroup"
            aria-label={t(
              "settings.productivity.shortcuts.sendModeLabel",
              "发送消息按键",
            )}
          >
            <button
              type="button"
              role="radio"
              aria-checked={sendKeyMode === "enter"}
              data-testid="send-key-mode-enter"
              className={`productivity-send-mode-card${
                sendKeyMode === "enter" ? " is-active" : ""
              }`}
              onClick={() => handleSendModeSelect("enter")}
            >
              <Kbd shortcut="Enter" />
              <span className="productivity-send-mode-card__title">
                {t(
                  "settings.productivity.shortcuts.sendModeEnter",
                  "Enter 发送，Shift + Enter 换行",
                )}
              </span>
            </button>

            <button
              type="button"
              role="radio"
              aria-checked={sendKeyMode === "mod+enter"}
              data-testid="send-key-mode-mod-enter"
              className={`productivity-send-mode-card${
                sendKeyMode === "mod+enter" ? " is-active" : ""
              }`}
              onClick={() => handleSendModeSelect("mod+enter")}
            >
              <Kbd shortcut="Mod+Enter" />
              <span className="productivity-send-mode-card__title">
                {t(
                  "settings.productivity.shortcuts.sendModeModEnter",
                  "⌘/Ctrl + Enter 发送，Enter 换行",
                )}
              </span>
            </button>
          </div>

          <div className="productivity-toggle-row">
            <div className="productivity-toggle-row__text">
              <span className="productivity-toggle-row__title">
                {t(
                  "settings.productivity.shortcuts.hintModeLabel",
                  "长按修饰键显示快捷键提示",
                )}
              </span>
              <p className="productivity-toggle-row__desc">
                {t(
                  "settings.productivity.shortcuts.hintModeDescription",
                  "按住 ⌘/Ctrl 或按下序列前缀（如 G）时，在底部浮现当前可用快捷键。",
                )}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={hotkeyHintsEnabled}
              aria-label={t(
                "settings.productivity.shortcuts.hintModeLabel",
                "长按修饰键显示快捷键提示",
              )}
              data-testid="toggle-hotkey-hints"
              className="productivity-switch"
              onClick={() => {
                void preferences
                  .setHotkeyHintsEnabled(!hotkeyHintsEnabled)
                  .catch(() => {});
              }}
            >
              <span className="productivity-switch__thumb" />
            </button>
          </div>

          <div className="productivity-toggle-row">
            <div className="productivity-toggle-row__text">
              <span className="productivity-toggle-row__title">
                {t(
                  "settings.productivity.shortcuts.suspendCharKeysLabel",
                  "禁用无修饰单键与双键序列（无障碍）",
                )}
              </span>
              <p className="productivity-toggle-row__desc">
                {t(
                  "settings.productivity.shortcuts.suspendCharKeysDescription",
                  "关闭 ? 与 G → * 等纯字符快捷键，避免语音输入或屏幕阅读器误触。",
                )}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={suspendCharacterKeys}
              aria-label={t(
                "settings.productivity.shortcuts.suspendCharKeysLabel",
                "禁用无修饰单键与双键序列（无障碍）",
              )}
              data-testid="toggle-suspend-character-keys"
              className="productivity-switch"
              onClick={() => {
                void preferences
                  .setSuspendCharacterKeys(!suspendCharacterKeys)
                  .catch(() => {});
              }}
            >
              <span className="productivity-switch__thumb" />
            </button>
          </div>
        </div>
      </SettingSection>

      <SettingSection
        title={t("settings.productivity.shortcuts.title", "键盘快捷键")}
        description={t(
          "settings.productivity.shortcuts.description",
          "查看并自定义常用操作的键盘快捷键，修改后自动跨设备同步。",
        )}
      >
        <HotkeysProvider
          appHotkeys={noloAppHotkeys}
          customHotkeys={tanstackCustomHotkeys}
          onCustomHotkeysChange={handleCustomHotkeysChange}
        >
          <ShortcutsEditorBody
            customHotkeys={customHotkeys}
            sendKeyMode={sendKeyMode}
          />
        </HotkeysProvider>
      </SettingSection>
    </div>
  );
};

export default Productivity;
