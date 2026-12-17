import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "app-contracts/i18n/react";
import type { Key } from "react-aria-components";
import {
  Boxes as LuBoxes,
  Bot as LuBot,
  Brain as LuBrain,
  Clock as LuClock,
  Compass as LuCompass,
  Keyboard as LuKeyboard,
  LoaderCircle as LuLoaderCircle,
  MessageSquarePlus as LuMessageSquarePlus,
  Plug as LuPlug,
} from "lucide-react";
import { useNavigate } from "app-contracts/routing";
import { resolveEffectiveHotkeyBinding } from "app/settings/appHotkeysContract";
import { formatCompactHotkeyBadge } from "app/settings/shortcutUtils";
import { useCustomHotkeysPreference } from "app/settings/userPreferencesStore";
import {
  setCheatSheetOpen,
  useExclusiveEscapeOverlay,
  useRegisterAppHotkeyAction,
} from "app/settings/hotkeyRuntimeBridge";
import {
  enableNextStackNavViewTransition,
  isDialogDetailPath,
} from "app/stackNavViewTransitions";
import { useAppDispatch } from "app/store";
import { useUserId } from "identity";
import { useMyContentItems } from "app/hooks/useMyContentItems";
import { usePublicAgents } from "ai/agent/hooks/usePublicAgents";
import { getSpaceContentTypeLabel } from "create/space/contentLabels";
import { changeSpace } from "create/space/spaceThunks";
import { useAllMemberSpaces } from "create/space/spaceMembershipStore";
import { ITEM_ICONS, type ItemType } from "create/space/sidebarItemShared";
import { Header, MenuItem, MenuSection } from "render/web/ui/Menu";
import Kbd from "render/web/ui/Kbd";
import * as stylex from "@stylexjs/stylex";
import { commandPaletteStyles as cpStyles } from "./commandPaletteStyles";
import { CommandPalette } from "./CommandPalette";
import {
  buildContentPaletteEntries,
  buildPaletteEntryPath,
  buildPublicAgentPaletteEntries,
  buildSpacePaletteEntries,
  SIDEBAR_PALETTE_IDLE_LIMITS,
  SIDEBAR_PALETTE_LIMITS,
  type SidebarPaletteEntry,
} from "./sidebarCommandPaletteEntries";

const EMPTY_EXCLUDED_KEYS: ReadonlySet<string> = new Set();

const resolveContentIcon = (
  entry: Extract<SidebarPaletteEntry, { kind: "content" }>,
) => {
  const type = (entry.contentType || "").toLowerCase() as ItemType;
  if (type in ITEM_ICONS) return ITEM_ICONS[type];
  if (entry.contentKey.startsWith("dialog-")) return ITEM_ICONS.dialog;
  if (entry.contentKey.startsWith("page-")) return ITEM_ICONS.page;
  if (entry.contentKey.startsWith("meta-")) return ITEM_ICONS.table;
  if (entry.contentKey.startsWith("agent-")) {
    return ITEM_ICONS.agent;
  }
  if (entry.contentKey.startsWith("app-")) return ITEM_ICONS.app;
  if (entry.contentKey.startsWith("image-")) return ITEM_ICONS.image;
  return ITEM_ICONS.file;
};

const PaletteEntryItem = ({ entry }: { entry: SidebarPaletteEntry }) => {
  if (entry.kind === "space") {
    return (
      <MenuItem
        id={entry.id}
        textValue={entry.textValue}
        data-hook="chat-esc-cp-item"
      >
        <LuBoxes size={16} aria-hidden="true" />
        <span slot="label" {...stylex.props(cpStyles.itemLabel)}>
          {entry.title}
        </span>
        <span {...stylex.props(cpStyles.itemMeta)}>{entry.meta}</span>
      </MenuItem>
    );
  }

  if (entry.kind === "public-agent") {
    return (
      <MenuItem
        id={entry.id}
        textValue={entry.textValue}
        data-hook="chat-esc-cp-item"
      >
        <LuBot size={16} aria-hidden="true" />
        <span slot="label" {...stylex.props(cpStyles.itemLabel)}>
          {entry.title}
        </span>
        <span {...stylex.props(cpStyles.itemMeta)}>{entry.meta}</span>
      </MenuItem>
    );
  }

  const Icon = resolveContentIcon(entry);
  return (
    <MenuItem
      id={entry.id}
      textValue={entry.textValue}
      data-hook="chat-esc-cp-item"
    >
      <Icon size={16} aria-hidden="true" />
      <span slot="label" {...stylex.props(cpStyles.itemLabel)}>
        {entry.title}
      </span>
      <span {...stylex.props(cpStyles.itemMeta)}>{entry.meta}</span>
    </MenuItem>
  );
};

type PublicAgentsSnapshot = {
  agents: any[];
  loading: boolean;
};

/** Mounts public-agent fetch only after the palette has been opened once. */
function useLazyPublicAgents(enabled: boolean) {
  const [warmed, setWarmed] = useState(false);
  const [snapshot, setSnapshot] = useState<PublicAgentsSnapshot>({
    agents: [],
    loading: false,
  });

  useEffect(() => {
    if (enabled) setWarmed(true);
  }, [enabled]);

  return { warmed, snapshot, setSnapshot };
}

function PublicAgentsWarmup({
  onSnapshot,
}: {
  onSnapshot: (snapshot: PublicAgentsSnapshot) => void;
}) {
  const { data: publicAgents = [], loading } = usePublicAgents({
    limit: SIDEBAR_PALETTE_LIMITS.publicAgents,
    sortBy: "recommended",
    summary: true,
  });

  useEffect(() => {
    onSnapshot({ agents: publicAgents, loading });
  }, [publicAgents, loading, onSnapshot]);

  return null;
}

export type SidebarCommandPaletteProps = {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
};

export function SidebarCommandPalette(props: SidebarCommandPaletteProps) {
  const { isOpen, onOpenChange } = props;

  // 全局搜索快捷键（默认 Mod+K，随用户改键实时生效）始终常驻外层，
  // 同时在打开态挂入 LIFO 独占浮层栈，防止 Esc 穿透打断后台流式输出。
  useRegisterAppHotkeyAction("nav.commandPalette", () => {
    onOpenChange(!isOpen);
  });
  useExclusiveEscapeOverlay(
    "sidebar-command-palette",
    isOpen,
    () => {
      onOpenChange(false);
    },
    { allowAppHotkeys: ["nav.commandPalette"] },
  );

  if (!isOpen) return null;
  return <SidebarCommandPaletteOpen {...props} />;
}

function SidebarCommandPaletteOpen({
  isOpen,
  onOpenChange,
}: SidebarCommandPaletteProps) {
  const { t } = useTranslation(["space", "common"]);
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const currentUserId = useUserId();
  const customHotkeys = useCustomHotkeysPreference();
  const cheatSheetBadge = useMemo(() => {
    const binding = resolveEffectiveHotkeyBinding(
      "help.cheatSheet",
      customHotkeys,
    );
    return binding ? formatCompactHotkeyBadge(binding) : "";
  }, [customHotkeys]);
  const memberSpaces = useAllMemberSpaces();
  const { items: recentItems } = useMyContentItems();
  const [query, setQuery] = useState("");
  const {
    warmed: publicAgentsWarmed,
    snapshot: publicAgentsSnapshot,
    setSnapshot: setPublicAgentsSnapshot,
  } = useLazyPublicAgents(isOpen);
  const handlePublicAgentsSnapshot = useCallback(
    (snapshot: PublicAgentsSnapshot) => {
      setPublicAgentsSnapshot(snapshot);
    },
    [setPublicAgentsSnapshot],
  );

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) setQuery("");
      onOpenChange(nextOpen);
    },
    [onOpenChange],
  );

  const isIdle = query.trim().length === 0;
  const limits = isIdle ? SIDEBAR_PALETTE_IDLE_LIMITS : SIDEBAR_PALETTE_LIMITS;

  const typeLabel = useCallback(
    (item: Parameters<typeof getSpaceContentTypeLabel>[0]) =>
      getSpaceContentTypeLabel(item, t),
    [t],
  );

  const spaceEntries = useMemo(
    () =>
      buildSpacePaletteEntries(
        memberSpaces,
        t("space_list", "空间"),
        t("unnamedSpace", "未命名空间"),
        limits.spaces,
      ),
    [memberSpaces, t, limits.spaces],
  );

  const contentEntries = useMemo(
    () =>
      buildContentPaletteEntries(
        recentItems,
        EMPTY_EXCLUDED_KEYS,
        typeLabel,
        limits.content,
      ),
    [recentItems, typeLabel, limits.content],
  );

  const publicEntries = useMemo(
    () =>
      buildPublicAgentPaletteEntries(
        publicAgentsSnapshot.agents,
        EMPTY_EXCLUDED_KEYS,
        t("common:homeTabs.aiPlaza", "AI 广场"),
        limits.publicAgents,
      ),
    [publicAgentsSnapshot.agents, t, limits.publicAgents],
  );

  const showPublicLoading =
    !isIdle &&
    publicAgentsWarmed &&
    publicAgentsSnapshot.loading &&
    publicEntries.length === 0;

  const entryById = useMemo(() => {
    const map = new Map<string, SidebarPaletteEntry>();
    for (const entry of [
      ...spaceEntries,
      ...contentEntries,
      ...publicEntries,
    ]) {
      map.set(entry.id, entry);
    }
    return map;
  }, [spaceEntries, contentEntries, publicEntries]);

  const handleAction = useCallback(
    (key: Key) => {
      const keyStr = String(key);
      if (keyStr === "quick:new-chat") {
        navigate("/chat");
        handleOpenChange(false);
        return;
      }
      if (keyStr === "quick:memory") {
        navigate("/memory");
        handleOpenChange(false);
        return;
      }
      if (keyStr === "quick:mcp") {
        handleOpenChange(false);
        window.dispatchEvent(new Event("nolo:open-mcp-connect"));
        return;
      }
      if (keyStr === "quick:explore") {
        navigate("/explore");
        handleOpenChange(false);
        return;
      }
      if (keyStr === "quick:automations") {
        navigate("/automations");
        handleOpenChange(false);
        return;
      }
      if (keyStr === "quick:shortcuts") {
        handleOpenChange(false);
        setCheatSheetOpen(true);
        return;
      }
      const entry = entryById.get(keyStr);
      if (!entry) return;

      if (entry.kind === "space") {
        void (dispatch as any)((changeSpace as any)(entry.spaceId));
        navigate(`/space/${entry.spaceId}`);
        handleOpenChange(false);
        return;
      }

      if (entry.kind === "public-agent") {
        navigate(`/${entry.agentKey}`);
        handleOpenChange(false);
        return;
      }

      const to = buildPaletteEntryPath(entry, currentUserId);
      if (isDialogDetailPath(to)) enableNextStackNavViewTransition();
      navigate(to);
      handleOpenChange(false);
    },
    [entryById, dispatch, navigate, currentUserId, handleOpenChange],
  );

  const sections = [
    {
      id: "spaces",
      title: t("space_list", "空间"),
      entries: spaceEntries,
    },
    {
      id: "content",
      title: t("allView.recent", "最近"),
      entries: contentEntries,
    },
    {
      id: "publicAgents",
      title: t("common:homeTabs.aiPlaza", "AI 广场"),
      entries: publicEntries,
    },
  ] as const;

  return (
    <>
      {publicAgentsWarmed ? (
        <PublicAgentsWarmup onSnapshot={handlePublicAgentsSnapshot} />
      ) : null}
      <CommandPalette
        isOpen={isOpen}
        onOpenChange={handleOpenChange}
        onAction={handleAction}
        enableGlobalShortcut={false}
        inputValue={query}
        onInputChange={setQuery}
        placeholder={t(
          "command_palette_placeholder",
          "搜索空间、最近内容、AI 或命令…",
        )}
        searchAriaLabel={t("common:search", "搜索")}
        emptyState={t("search_no_results", "没有找到结果")}
        aria-label={t("common:search", "搜索")}
        footer={
          <>
            <span
              {...stylex.props(cpStyles.footerHint)}
              data-hook="chat-esc-cp-footer-hint"
            >
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd>
              {t("command_palette_hint_navigate", "导航")}
            </span>
            <span
              {...stylex.props(cpStyles.footerHint)}
              data-hook="chat-esc-cp-footer-hint"
            >
              <Kbd>Enter</Kbd>
              {t("command_palette_hint_open", "打开")}
            </span>
            <span
              {...stylex.props(cpStyles.footerHint)}
              data-hook="chat-esc-cp-footer-hint"
            >
              <Kbd>Esc</Kbd>
              {t("command_palette_hint_close", "关闭")}
            </span>
          </>
        }
      >
        {sections.map((section) => {
          const isPublicSection = section.id === "publicAgents";
          if (
            section.entries.length === 0 &&
            !(isPublicSection && showPublicLoading)
          ) {
            return null;
          }

          return (
            <MenuSection
              key={section.id}
              id={section.id}
              {...stylex.props(cpStyles.section)}
            >
              <Header data-hook="chat-esc-cp-section-header">
                {section.title}
              </Header>
              {section.entries.map((entry) => (
                <PaletteEntryItem key={entry.id} entry={entry} />
              ))}
              {isPublicSection && showPublicLoading ? (
                <MenuItem
                  id="public-agents-loading"
                  textValue={t(
                    "command_palette_loading_plaza",
                    "正在加载 AI 广场",
                  )}
                  isDisabled
                  data-hook="chat-esc-cp-item chat-esc-cp-item-status"
                >
                  <LuLoaderCircle
                    size={16}
                    aria-hidden="true"
                    data-hook="chat-esc-cp-spinner"
                    {...stylex.props(cpStyles.spinner)}
                  />
                  <span slot="label" {...stylex.props(cpStyles.itemLabel)}>
                    {t("command_palette_loading_plaza", "正在加载 AI 广场…")}
                  </span>
                </MenuItem>
              ) : null}
            </MenuSection>
          );
        })}
        <MenuSection id="quick-actions" {...stylex.props(cpStyles.section)}>
          <Header data-hook="chat-esc-cp-section-header">
            {t("common:quickActions", "快捷操作")}
          </Header>
          <MenuItem
            id="quick:new-chat"
            textValue={`${t("common:newChat", "新建对话")} new chat /chat`}
            data-hook="chat-esc-cp-item"
          >
            <LuMessageSquarePlus size={16} aria-hidden="true" />
            <span slot="label" {...stylex.props(cpStyles.itemLabel)}>
              {t("common:newChat", "新建对话")}
            </span>
            <span {...stylex.props(cpStyles.itemMeta)}>/chat</span>
          </MenuItem>
          <MenuItem
            id="quick:memory"
            textValue={`${t("common:longTermMemory", "长期记忆")} memory /memory`}
            data-hook="chat-esc-cp-item"
          >
            <LuBrain size={16} aria-hidden="true" />
            <span slot="label" {...stylex.props(cpStyles.itemLabel)}>
              {t("common:longTermMemory", "长期记忆")}
            </span>
            <span {...stylex.props(cpStyles.itemMeta)}>/memory</span>
          </MenuItem>
          <MenuItem
            id="quick:mcp"
            textValue={`${t("common:connectMcp", "接入 MCP")} mcp`}
            data-hook="chat-esc-cp-item"
          >
            <LuPlug size={16} aria-hidden="true" />
            <span slot="label" {...stylex.props(cpStyles.itemLabel)}>
              {t("common:connectMcp", "接入 MCP")}
            </span>
            <span {...stylex.props(cpStyles.itemMeta)}>MCP</span>
          </MenuItem>
          <MenuItem
            id="quick:explore"
            textValue={`${t("common:homeTabs.aiPlaza", "AI 广场")} explore plaza /explore`}
            data-hook="chat-esc-cp-item"
          >
            <LuCompass size={16} aria-hidden="true" />
            <span slot="label" {...stylex.props(cpStyles.itemLabel)}>
              {t("common:homeTabs.aiPlaza", "AI 广场")}
            </span>
            <span {...stylex.props(cpStyles.itemMeta)}>/explore</span>
          </MenuItem>
          <MenuItem
            id="quick:automations"
            textValue={`${t("common:automations", "自动化")} automations schedules /automations`}
            data-hook="chat-esc-cp-item"
          >
            <LuClock size={16} aria-hidden="true" />
            <span slot="label" {...stylex.props(cpStyles.itemLabel)}>
              {t("common:automations", "自动化")}
            </span>
            <span {...stylex.props(cpStyles.itemMeta)}>/automations</span>
          </MenuItem>
          <MenuItem
            id="quick:shortcuts"
            textValue={`${t("settings.productivity.shortcuts.title", "键盘快捷键")} keyboard shortcuts hotkeys ?`}
            data-hook="chat-esc-cp-item"
          >
            <LuKeyboard size={16} aria-hidden="true" />
            <span slot="label" {...stylex.props(cpStyles.itemLabel)}>
              {t("settings.productivity.shortcuts.title", "键盘快捷键")}
            </span>
            {cheatSheetBadge ? (
              <span {...stylex.props(cpStyles.itemMeta)}>
                {cheatSheetBadge}
              </span>
            ) : null}
          </MenuItem>
        </MenuSection>
      </CommandPalette>
    </>
  );
}
