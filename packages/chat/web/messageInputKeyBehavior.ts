import {
  DEFAULT_SEND_KEY_MODE,
  matchesSendKeyMode,
  type SendKeyMode,
} from "app/settings/appHotkeysContract";

export type MessageInputKeyAction =
  | "none"
  | "suggestion-next"
  | "suggestion-prev"
  | "suggestion-select"
  | "suggestion-close"
  | "send";

/**
 * Suggestion-surface-generic key decision for the composer textarea.
 * Arrow/Enter/Tab/Escape route to the unified suggestion actions while the
 * surface is open, regardless of whether the active provider is an agent
 * @mention or a slash command. IME-deferred Enter, modal ownership, mobile
 * Enter behavior, and user `sendKeyMode` ("enter" vs "mod+enter") are unified here.
 */
export const decideMessageInputKeyAction = ({
  key,
  shiftKey,
  altKey = false,
  modKey = false,
  sendKeyMode = DEFAULT_SEND_KEY_MODE,
  isMobile,
  hasSuggestionMenu,
  shouldDeferEnterForIme,
  hasActiveModal = false,
}: {
  key: string;
  shiftKey: boolean;
  altKey?: boolean;
  modKey?: boolean;
  sendKeyMode?: SendKeyMode;
  isMobile: boolean;
  hasSuggestionMenu: boolean;
  shouldDeferEnterForIme: boolean;
  hasActiveModal?: boolean;
}): MessageInputKeyAction => {
  if (hasActiveModal && key === "Enter" && !shiftKey) {
    return "none";
  }

  if (hasSuggestionMenu) {
    if (key === "ArrowDown") {
      return "suggestion-next";
    }

    if (key === "ArrowUp") {
      return "suggestion-prev";
    }

    if (key === "Enter") {
      if (shouldDeferEnterForIme) {
        return "none";
      }
      return "suggestion-select";
    }

    if (key === "Tab") {
      return "suggestion-select";
    }

    if (key === "Escape") {
      return "suggestion-close";
    }
  }

  if (
    !isMobile &&
    !shouldDeferEnterForIme &&
    matchesSendKeyMode({ key, shiftKey, altKey, modKey, sendKeyMode })
  ) {
    return "send";
  }

  return "none";
};
