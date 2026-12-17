import React, { useCallback, useEffect, useMemo } from "react";
import {
  HotkeysProvider,
  getHotkeyManager,
  useAppHotkeys,
  useHotkeyHints,
  useHotkeys,
} from "@tanstack/react-hotkeys";
import {
  Keyboard as LuKeyboard,
  Settings2 as LuSettings2,
  X as LuX,
} from "lucide-react";
import { useNavigate } from "app-contracts/routing";
import { useTranslation } from "app-contracts/i18n/react";
import {
  APP_HOTKEY_BY_ID,
  APP_HOTKEY_CATALOG,
  APP_HOTKEY_IDS,
  isAppHotkeyId,
  resolveEffectiveHotkeyBinding,
  type AppHotkeyId,
  type CustomHotkeysRecord,
  type HotkeyGroupId,
  type SendKeyMode,
} from "app/settings/appHotkeysContract";
import {
  getExclusiveOverlayStack,
  hasEnabledAppHotkeyAction,
  setCheatSheetOpen,
  setTanstackHotkeysRuntimeActive,
  syncFallbackHotkeyPreferences,
  toggleCheatSheet,
  triggerAppHotkeyAction,
  useCheatSheetOpen,
  useExclusiveEscapeOverlay,
  useHotkeyBridgeRevision,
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
import { BaseModal } from "render/web/ui/modal/BaseModal";
import "./GlobalHotkeysRuntime.css";

function focusPrimaryChatTextarea() {
  if (typeof document === "undefined") return;
  const el = document.querySelector<HTMLTextAreaElement>(
    '[data-testid="quick-chat-input"], textarea.message-input__textarea',
  );
  el?.focus();
}

function ActiveAppHotkeysBindings() {
  const navigate = useNavigate();
  const appHotkeys = useAppHotkeys();
  // Subscribe so dynamic route/overlay changes refresh `enabled` flags & scopes.
  const bridgeRevision = useHotkeyBridgeRevision();
  const overlays = getExclusiveOverlayStack();
  const topOverlay =
    overlays.length > 0 ? overlays[overlays.length - 1]! : null;

  const openOrToggleCommandPalette = useCallback((event: KeyboardEvent) => {
    if (triggerAppHotkeyAction("nav.commandPalette", event)) {
      return;
    }
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event("nolo:navigation-search"));
    }
  }, []);

  const goNewChat = useCallback(() => {
    navigate("/chat");
    if (typeof window !== "undefined") {
      window.requestAnimationFrame(focusPrimaryChatTextarea);
    }
  }, [navigate]);

  const executeHotkeyById = useCallback(
    (id: AppHotkeyId, event: KeyboardEvent) => {
      switch (id) {
        case "nav.commandPalette":
          openOrToggleCommandPalette(event);
          return;
        case "help.cheatSheet":
          toggleCheatSheet();
          return;
        case "chat.new":
        case "nav.goChat":
          goNewChat();
          return;
        case "nav.goExplore":
          navigate("/explore");
          return;
        case "nav.goMemory":
          navigate("/memory");
          return;
        case "nav.goAutomations":
          navigate("/automations");
          return;
        case "nav.goSettings":
          navigate("/settings/productivity");
          return;
        default:
          triggerAppHotkeyAction(id, event);
      }
    },
    [goNewChat, navigate, openOrToggleCommandPalette],
  );

  const isGlobalHotkeyEnabled = useCallback((id: AppHotkeyId): boolean => {
    switch (id) {
      case "nav.commandPalette":
      case "help.cheatSheet":
      case "chat.new":
      case "nav.goChat":
      case "nav.goExplore":
      case "nav.goMemory":
      case "nav.goAutomations":
      case "nav.goSettings":
        return true;
      default:
        return hasEnabledAppHotkeyAction(id);
    }
  }, []);

  useEffect(() => {
    if (!topOverlay) return;
    const manager = getHotkeyManager();
    return manager.activateScope(topOverlay.scopeId, { exclusive: true });
  }, [topOverlay]);

  const scopedDefinitions = useMemo(() => {
    if (!topOverlay || topOverlay.allowAppHotkeys.length === 0) return [];
    const allowedSet = new Set<AppHotkeyId>(topOverlay.allowAppHotkeys);
    return APP_HOTKEY_IDS.filter((id) => allowedSet.has(id)).map((id) => ({
      hotkey: appHotkeys[id],
      callback: (event: KeyboardEvent) => {
        executeHotkeyById(id, event);
      },
      options: {
        scope: topOverlay.scopeId,
        enabled: id === "help.cheatSheet" ? true : isGlobalHotkeyEnabled(id),
        ...(APP_HOTKEY_BY_ID[id].ignoreInputs === true
          ? { ignoreInputs: true as const }
          : {}),
      },
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    appHotkeys,
    bridgeRevision,
    executeHotkeyById,
    isGlobalHotkeyEnabled,
    topOverlay,
  ]);

  useHotkeys(scopedDefinitions);

  const definitions = useMemo(
    () =>
      APP_HOTKEY_IDS.map((id) => ({
        hotkey: appHotkeys[id],
        callback: (event: KeyboardEvent) => {
          executeHotkeyById(id, event);
        },
        options: {
          enabled: isGlobalHotkeyEnabled(id),
          ...(APP_HOTKEY_BY_ID[id].ignoreInputs === true
            ? { ignoreInputs: true as const }
            : {}),
        },
      })),
    // bridgeRevision intentionally forces enabled-flag recomputation on route/overlay change
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [appHotkeys, bridgeRevision, executeHotkeyById, isGlobalHotkeyEnabled],
  );

  useHotkeys(definitions);
  return null;
}

function HotkeyHintHud() {
  const { t } = useTranslation();
  const hints = useHotkeyHints({ delay: 380 });

  const visibleItems = useMemo(() => {
    const items: Array<{
      id: string;
      binding: string | readonly string[];
      label: string;
    }> = [];
    const seen = new Set<string>();

    for (const reg of hints) {
      const appId = reg.options.appHotkeyId;
      const dedupeKey = appId ?? reg.id;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const catalogEntry =
        appId && isAppHotkeyId(appId) ? APP_HOTKEY_BY_ID[appId] : null;
      const label = catalogEntry
        ? t(catalogEntry.labelKey, catalogEntry.defaultLabel)
        : (reg.options.meta?.name ?? "");
      if (!label) continue;

      const binding: string | readonly string[] = reg.hotkey;
      items.push({ id: dedupeKey, binding, label });
      if (items.length >= 6) break;
    }
    return items;
  }, [hints, t]);

  if (visibleItems.length === 0) return null;

  return (
    <div
      className="nolo-hotkey-hint-hud"
      role="status"
      aria-live="polite"
      data-testid="nolo-hotkey-hint-hud"
    >
      {visibleItems.map((item) => (
        <span key={item.id} className="nolo-hotkey-hint-hud__item">
          <Kbd shortcut={item.binding} />
          <span className="nolo-hotkey-hint-hud__label">{item.label}</span>
        </span>
      ))}
    </div>
  );
}

const GROUP_ORDER: readonly HotkeyGroupId[] = [
  "navigation",
  "chat",
  "document",
  "sequences",
];

function ShortcutsCheatSheetModal({
  isOpen,
  onClose,
  customHotkeys,
  sendKeyMode,
}: {
  isOpen: boolean;
  onClose: () => void;
  customHotkeys: CustomHotkeysRecord;
  sendKeyMode: SendKeyMode;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();

  useExclusiveEscapeOverlay("shortcuts-cheat-sheet", isOpen, onClose, {
    allowAppHotkeys: ["help.cheatSheet"],
    escapeHandledByModal: true,
  });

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
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      className="nolo-shortcuts-modal-shell"
    >
      <div
        className="nolo-shortcuts-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="nolo-shortcuts-modal-title"
        data-testid="shortcuts-cheat-sheet-dialog"
      >
        <header className="nolo-shortcuts-modal__header">
          <div className="nolo-shortcuts-modal__title-wrap">
            <LuKeyboard size={16} aria-hidden="true" />
            <h2
              id="nolo-shortcuts-modal-title"
              className="nolo-shortcuts-modal__title"
            >
              {t("settings.productivity.shortcuts.title", "键盘快捷键")}
            </h2>
          </div>
          <div className="nolo-shortcuts-modal__actions">
            <button
              type="button"
              className="nolo-shortcuts-modal__customize-btn"
              data-testid="shortcuts-cheat-sheet-customize"
              onClick={() => {
                onClose();
                navigate("/settings/productivity");
              }}
            >
              <LuSettings2 size={13} aria-hidden="true" />
              <span>
                {t("settings.productivity.shortcuts.customize", "自定义快捷键")}
              </span>
            </button>
            <button
              type="button"
              className="nolo-shortcuts-modal__close-btn"
              aria-label={t("common:close", "关闭")}
              onClick={onClose}
            >
              <LuX size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="nolo-shortcuts-modal__body">
          {GROUP_ORDER.map((groupId) => {
            const entries = APP_HOTKEY_CATALOG.filter(
              (item) => item.group === groupId,
            );
            return (
              <section key={groupId} className="nolo-shortcuts-modal__group">
                <h3 className="nolo-shortcuts-modal__group-title">
                  {groupLabels[groupId]}
                </h3>
                <ul className="nolo-shortcuts-modal__list">
                  {groupId === "chat" && (
                    <li className="nolo-shortcuts-modal__row">
                      <span>
                        {t(
                          "settings.productivity.shortcuts.sendMessage",
                          "发送消息",
                        )}
                      </span>
                      <Kbd
                        shortcut={
                          sendKeyMode === "mod+enter" ? "Mod+Enter" : "Enter"
                        }
                      />
                    </li>
                  )}
                  {entries.map((entry) => {
                    const effective = resolveEffectiveHotkeyBinding(
                      entry.id,
                      customHotkeys,
                    );
                    return (
                      <li
                        key={entry.id}
                        className={`nolo-shortcuts-modal__row${
                          effective === null
                            ? " nolo-shortcuts-modal__row--unbound"
                            : ""
                        }`}
                      >
                        <span>{t(entry.labelKey, entry.defaultLabel)}</span>
                        {effective ? (
                          <Kbd shortcut={effective} />
                        ) : (
                          <span className="nolo-shortcuts-modal__unbound">
                            {t(
                              "settings.productivity.shortcuts.none",
                              "已禁用",
                            )}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
      </div>
    </BaseModal>
  );
}

const GlobalHotkeysRuntime: React.FC = () => {
  const preferences = useUserPreferencesActions();
  const customHotkeys = useCustomHotkeysPreference();
  const sendKeyMode = useSendKeyMode();
  const hotkeyHintsEnabled = useHotkeyHintsEnabled();
  const suspendCharacterKeys = useSuspendCharacterKeysPreference();
  const cheatSheetOpen = useCheatSheetOpen();

  useEffect(() => {
    syncFallbackHotkeyPreferences({ customHotkeys, suspendCharacterKeys });
  }, [customHotkeys, suspendCharacterKeys]);

  useEffect(() => {
    setTanstackHotkeysRuntimeActive(true);
    return () => {
      setTanstackHotkeysRuntimeActive(false);
    };
  }, []);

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

  const defaultOptions = useMemo(
    () => ({
      hotkey: {
        ignoreDefaultPrevented: true,
        timeout: 1000,
      },
      hotkeyHint: {
        delay: 380,
      },
    }),
    [],
  );

  return (
    <HotkeysProvider
      appHotkeys={noloAppHotkeys}
      customHotkeys={tanstackCustomHotkeys}
      onCustomHotkeysChange={handleCustomHotkeysChange}
      hotkeyHintMode={hotkeyHintsEnabled ? "matching" : "off"}
      suspendCharacterKeys={suspendCharacterKeys}
      defaultOptions={defaultOptions}
    >
      <ActiveAppHotkeysBindings />
      {hotkeyHintsEnabled ? <HotkeyHintHud /> : null}
      <ShortcutsCheatSheetModal
        isOpen={cheatSheetOpen}
        onClose={() => setCheatSheetOpen(false)}
        customHotkeys={customHotkeys}
        sendKeyMode={sendKeyMode}
      />
    </HotkeysProvider>
  );
};

export default GlobalHotkeysRuntime;
