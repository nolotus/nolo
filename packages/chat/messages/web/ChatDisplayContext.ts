import { createContext, useContext } from "react";

export type ChatDisplaySurface = "primary" | "embedded";

export interface ChatDisplayContextValue {
  /** When true, AppDeployCard starts collapsed (no iframe) */
  compactDeployCards: boolean;
  /** Optional explicit surface marker ("primary" main chat vs "embedded" side panel). */
  surface?: ChatDisplaySurface;
}

export const ChatDisplayContext = createContext<ChatDisplayContextValue>({
  compactDeployCards: false,
});

export function useChatDisplayContext() {
  return useContext(ChatDisplayContext);
}

/**
 * Primary chat view vs embedded/side-panel assistant (e.g. PageAssistantPanel).
 * Only the primary chat surface participates in the `quick-chat-composer`
 * shared-element View Transition so concurrent panels never cause duplicate names.
 */
export function isPrimaryChatSurface(context: ChatDisplayContextValue): boolean {
  if (context.surface) {
    return context.surface === "primary";
  }
  return !context.compactDeployCards;
}
