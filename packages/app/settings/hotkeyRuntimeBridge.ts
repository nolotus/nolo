import { useEffect, useRef, useSyncExternalStore } from "react";
import {
  APP_HOTKEY_BY_ID,
  APP_HOTKEY_IDS,
  EMPTY_CUSTOM_HOTKEYS,
  resolveEffectiveHotkeyCandidates,
  type AppHotkeyId,
  type CustomHotkeysRecord,
} from "./appHotkeysContract";
import { matchShortcut, parseShortcut } from "./shortcutUtils";

interface RegisteredActionEntry {
  readonly token: symbol;
  handler: (event?: KeyboardEvent) => void;
  enabled: boolean;
}

export interface ExclusiveOverlayEntry {
  readonly token: symbol;
  readonly scopeId: string;
  readonly allowAppHotkeys: readonly AppHotkeyId[];
  readonly escapeHandledByModal: boolean;
  onClose: () => void;
}

const actionStacks = new Map<AppHotkeyId, RegisteredActionEntry[]>();
let overlayStack: ExclusiveOverlayEntry[] = [];
let tanstackRuntimeActive = false;
let fallbackCustomHotkeys: CustomHotkeysRecord = EMPTY_CUSTOM_HOTKEYS;
let fallbackSuspendCharacterKeys = false;
let cheatSheetOpen = false;
let bridgeRevision = 0;
let bridgeListenerTarget: Document | null = null;

const bridgeListeners = new Set<() => void>();
const notifyBridgeListeners = () => {
  bridgeRevision += 1;
  for (const listener of bridgeListeners) {
    listener();
  }
};

export function subscribeHotkeyRuntimeBridge(listener: () => void): () => void {
  bridgeListeners.add(listener);
  return () => {
    bridgeListeners.delete(listener);
  };
}

export function getHotkeyBridgeRevision(): number {
  return bridgeRevision;
}

export function useHotkeyBridgeRevision(): number {
  return useSyncExternalStore(
    subscribeHotkeyRuntimeBridge,
    getHotkeyBridgeRevision,
    () => 0,
  );
}

export function hasActiveModalDialogInDom(
  doc: Document | undefined = typeof document !== "undefined"
    ? document
    : undefined,
): boolean {
  if (!doc) return false;
  const nodes = doc.querySelectorAll(
    '[role="dialog"][aria-modal="true"], [aria-modal="true"], .modal--open, .c-dialog, dialog[open], [role="dialog"]',
  );
  for (const node of nodes) {
    if (
      typeof (node as HTMLElement).closest === "function" &&
      (node as HTMLElement).closest('[data-modal-closing="true"]')
    ) {
      continue;
    }
    return true;
  }
  return false;
}

function hasActiveBaseModalInDom(
  doc: Document | undefined = typeof document !== "undefined"
    ? document
    : undefined,
): boolean {
  if (!doc) return false;
  return Boolean(doc.querySelector('.modal:not([data-modal-closing="true"])'));
}

export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as HTMLElement;
  const tagName =
    typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") {
    return true;
  }
  if (el.isContentEditable) return true;
  if (typeof el.closest === "function") {
    return Boolean(
      el.closest('[contenteditable="true"], [contenteditable=""]'),
    );
  }
  return false;
}

function isCharacterOnlyChord(chord: string): boolean {
  const parsed = parseShortcut(chord);
  if (parsed.ctrl || parsed.meta || parsed.alt) return false;
  const k = parsed.key.toLowerCase();
  return k !== "escape" && k !== "esc" && !/^f([1-9]|1[0-9]|2[0-4])$/.test(k);
}

function handleBridgeKeyDown(event: KeyboardEvent) {
  if (event.isComposing || event.defaultPrevented) return;

  // 1. LIFO exclusive overlay stack owns Escape even after TanStack Hotkeys mounts.
  //    TanStack's document-level `yieldsEscape` skips `Escape` whenever focus is on
  //    an `[aria-haspopup][aria-expanded="true"]` trigger or inside `role="menu"`,
  //    whereas our custom React menus/popovers register `useExclusiveEscapeOverlay`
  //    specifically to close on Escape. Modal-backed overlays (`BaseModal`) set
  //    `escapeHandledByModal: true` so `useFocusTrap` owns capture-phase Escape LIFO.
  if (overlayStack.length > 0) {
    const topOverlay = overlayStack[overlayStack.length - 1];
    if (
      event.key === "Escape" &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey
    ) {
      if (
        topOverlay &&
        !topOverlay.escapeHandledByModal &&
        !hasActiveBaseModalInDom()
      ) {
        event.preventDefault();
        event.stopPropagation();
        topOverlay.onClose();
      }
      return;
    }

    if (tanstackRuntimeActive) {
      return;
    }

    if (topOverlay && topOverlay.allowAppHotkeys.length > 0) {
      const editableTarget = isEditableEventTarget(event.target);
      for (const id of topOverlay.allowAppHotkeys) {
        if (id !== "help.cheatSheet" && !hasEnabledAppHotkeyAction(id)) {
          continue;
        }
        const candidates = resolveEffectiveHotkeyCandidates(
          id,
          fallbackCustomHotkeys,
        );
        for (const candidate of candidates) {
          if (typeof candidate !== "string") continue;
          const charOnly = isCharacterOnlyChord(candidate);
          if (charOnly && (fallbackSuspendCharacterKeys || editableTarget))
            continue;
          if (matchShortcut(event, candidate)) {
            event.preventDefault();
            if (id === "help.cheatSheet") {
              toggleCheatSheet();
            } else {
              triggerAppHotkeyAction(id, event);
            }
            return;
          }
        }
      }
    }
    return;
  }

  if (tanstackRuntimeActive) return;

  const editable = isEditableEventTarget(event.target);

  for (const id of APP_HOTKEY_IDS) {
    const isCheatSheetToggle = id === "help.cheatSheet";
    if (!isCheatSheetToggle && !hasEnabledAppHotkeyAction(id)) continue;
    if (
      (id === "chat.stopGeneration" ||
        id === "chat.toggleObjectAssistant" ||
        (isCheatSheetToggle && !cheatSheetOpen)) &&
      hasActiveModalDialogInDom()
    ) {
      continue;
    }

    const def = APP_HOTKEY_BY_ID[id];
    const candidates = resolveEffectiveHotkeyCandidates(
      id,
      fallbackCustomHotkeys,
    );
    for (const candidate of candidates) {
      if (typeof candidate !== "string") continue;
      const charOnly = isCharacterOnlyChord(candidate);
      if (fallbackSuspendCharacterKeys && charOnly) continue;
      const shouldIgnoreInputs =
        def.ignoreInputs === true || (def.ignoreInputs !== false && charOnly);
      if (shouldIgnoreInputs && editable) continue;

      if (matchShortcut(event, candidate)) {
        event.preventDefault();
        if (isCheatSheetToggle) {
          toggleCheatSheet();
        } else {
          triggerAppHotkeyAction(id, event);
        }
        return;
      }
    }
  }
}

function syncBridgeListener() {
  const currentDoc = typeof document !== "undefined" ? document : null;
  const needsListener =
    currentDoc !== null &&
    (overlayStack.length > 0 ||
      (!tanstackRuntimeActive &&
        (actionStacks.size > 0 || !fallbackSuspendCharacterKeys)));

  if (
    bridgeListenerTarget &&
    (!needsListener || bridgeListenerTarget !== currentDoc)
  ) {
    bridgeListenerTarget.removeEventListener("keydown", handleBridgeKeyDown);
    bridgeListenerTarget = null;
  }

  if (needsListener && currentDoc && !bridgeListenerTarget) {
    currentDoc.addEventListener("keydown", handleBridgeKeyDown);
    bridgeListenerTarget = currentDoc;
  }
}

export function setTanstackHotkeysRuntimeActive(active: boolean) {
  if (tanstackRuntimeActive === active) return;
  tanstackRuntimeActive = active;
  syncBridgeListener();
  notifyBridgeListeners();
}

export function isTanstackHotkeysRuntimeActive(): boolean {
  return tanstackRuntimeActive;
}

export function syncFallbackHotkeyPreferences(options: {
  customHotkeys: CustomHotkeysRecord;
  suspendCharacterKeys: boolean;
}) {
  fallbackCustomHotkeys = options.customHotkeys;
  fallbackSuspendCharacterKeys = options.suspendCharacterKeys;
}

export function registerAppHotkeyAction(
  id: AppHotkeyId,
  handler: (event?: KeyboardEvent) => void,
  enabled = true,
): {
  update: (
    nextHandler: (event?: KeyboardEvent) => void,
    nextEnabled: boolean,
  ) => void;
  dispose: () => void;
} {
  const token = Symbol(id);
  const entry: RegisteredActionEntry = { token, handler, enabled };
  const stack = actionStacks.get(id) ?? [];
  stack.push(entry);
  actionStacks.set(id, stack);
  syncBridgeListener();
  notifyBridgeListeners();

  return {
    update: (nextHandler, nextEnabled) => {
      const enabledChanged = entry.enabled !== nextEnabled;
      entry.handler = nextHandler;
      entry.enabled = nextEnabled;
      if (enabledChanged) notifyBridgeListeners();
    },
    dispose: () => {
      const current = actionStacks.get(id);
      if (!current) return;
      const filtered = current.filter((item) => item.token !== token);
      if (filtered.length === 0) {
        actionStacks.delete(id);
      } else {
        actionStacks.set(id, filtered);
      }
      syncBridgeListener();
      notifyBridgeListeners();
    },
  };
}

export function hasEnabledAppHotkeyAction(id: AppHotkeyId): boolean {
  const stack = actionStacks.get(id);
  if (!stack || stack.length === 0) return false;
  for (let i = stack.length - 1; i >= 0; i--) {
    if (stack[i]!.enabled) return true;
  }
  return false;
}

export function triggerAppHotkeyAction(
  id: AppHotkeyId,
  event?: KeyboardEvent,
): boolean {
  if (
    (id === "chat.stopGeneration" || id === "chat.toggleObjectAssistant") &&
    (overlayStack.length > 0 || hasActiveModalDialogInDom())
  ) {
    return false;
  }
  const stack = actionStacks.get(id);
  if (!stack || stack.length === 0) return false;
  for (let i = stack.length - 1; i >= 0; i--) {
    const candidate = stack[i]!;
    if (candidate.enabled) {
      candidate.handler(event);
      return true;
    }
  }
  return false;
}

export function useRegisterAppHotkeyAction(
  id: AppHotkeyId,
  handler: (event?: KeyboardEvent) => void,
  options?: { enabled?: boolean },
): void {
  const enabled = options?.enabled ?? true;
  const handleRef = useRef<ReturnType<typeof registerAppHotkeyAction> | null>(
    null,
  );
  const latestRef = useRef({ handler, enabled });
  latestRef.current = { handler, enabled };

  useEffect(() => {
    const handle = registerAppHotkeyAction(
      id,
      (ev) => latestRef.current.handler(ev),
      latestRef.current.enabled,
    );
    handleRef.current = handle;
    return () => {
      handle.dispose();
      handleRef.current = null;
    };
  }, [id]);

  useEffect(() => {
    handleRef.current?.update((ev) => latestRef.current.handler(ev), enabled);
  }, [enabled]);
}

let overlayCounter = 0;

export function pushExclusiveOverlay(
  scopePrefix: string,
  onClose: () => void,
  options?: {
    allowAppHotkeys?: readonly AppHotkeyId[];
    escapeHandledByModal?: boolean;
  },
): {
  readonly scopeId: string;
  updateOnClose: (nextOnClose: () => void) => void;
  dispose: () => void;
} {
  overlayCounter += 1;
  const token = Symbol(scopePrefix);
  const scopeId = `overlay:${scopePrefix}:${overlayCounter}`;
  const entry: ExclusiveOverlayEntry = {
    token,
    scopeId,
    allowAppHotkeys: options?.allowAppHotkeys ?? [],
    escapeHandledByModal: Boolean(options?.escapeHandledByModal),
    onClose,
  };
  overlayStack = [...overlayStack, entry];
  syncBridgeListener();
  notifyBridgeListeners();

  return {
    scopeId,
    updateOnClose: (nextOnClose) => {
      entry.onClose = nextOnClose;
    },
    dispose: () => {
      const next = overlayStack.filter((item) => item.token !== token);
      if (next.length !== overlayStack.length) {
        overlayStack = next;
        syncBridgeListener();
        notifyBridgeListeners();
      }
    },
  };
}

export function getExclusiveOverlayStack(): readonly ExclusiveOverlayEntry[] {
  return overlayStack;
}

/**
 * Registers an open popover/dropdown/modal as an exclusive LIFO Escape scope.
 * While active, Escape closes ONLY the most recently opened overlay and never
 * leaks to background actions such as stopping streaming AI generation.
 */
export function useExclusiveEscapeOverlay(
  scopePrefix: string,
  isOpen: boolean,
  onClose: () => void,
  options?: {
    allowAppHotkeys?: readonly AppHotkeyId[];
    escapeHandledByModal?: boolean;
  },
): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const allowedRef = useRef(options?.allowAppHotkeys);
  allowedRef.current = options?.allowAppHotkeys;
  const modalRef = useRef(options?.escapeHandledByModal);
  modalRef.current = options?.escapeHandledByModal;

  useEffect(() => {
    if (!isOpen) return;
    const handle = pushExclusiveOverlay(
      scopePrefix,
      () => {
        onCloseRef.current();
      },
      {
        allowAppHotkeys: allowedRef.current,
        escapeHandledByModal: modalRef.current,
      },
    );
    return () => {
      handle.dispose();
    };
  }, [isOpen, scopePrefix]);
}

export function getCheatSheetOpen(): boolean {
  return cheatSheetOpen;
}

export function setCheatSheetOpen(next: boolean) {
  if (cheatSheetOpen === next) return;
  cheatSheetOpen = next;
  notifyBridgeListeners();
}

export function toggleCheatSheet() {
  if (cheatSheetOpen) {
    setCheatSheetOpen(false);
    return;
  }
  if (hasActiveModalDialogInDom()) return;
  setCheatSheetOpen(true);
}

export function useCheatSheetOpen(): boolean {
  return useSyncExternalStore(
    subscribeHotkeyRuntimeBridge,
    getCheatSheetOpen,
    () => false,
  );
}

/** Resets all bridge state between isolated unit tests. */
export function resetHotkeyRuntimeBridgeForTests() {
  if (bridgeListenerTarget) {
    bridgeListenerTarget.removeEventListener("keydown", handleBridgeKeyDown);
    bridgeListenerTarget = null;
  }
  actionStacks.clear();
  overlayStack = [];
  tanstackRuntimeActive = false;
  fallbackCustomHotkeys = EMPTY_CUSTOM_HOTKEYS;
  fallbackSuspendCharacterKeys = false;
  cheatSheetOpen = false;
  notifyBridgeListeners();
}
