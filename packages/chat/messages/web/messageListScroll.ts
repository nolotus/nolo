export function updateSentMessageSpace(
  scroller: HTMLElement,
  row: HTMLElement,
  spacer: HTMLElement,
): number {
  const target =
    scroller.scrollTop +
    row.getBoundingClientRect().top -
    scroller.getBoundingClientRect().top;
  const contentHeight = scroller.scrollHeight - spacer.offsetHeight;
  const nextHeight = `${Math.max(0, target + scroller.clientHeight - contentHeight)}px`;
  if (spacer.style.height !== nextHeight) {
    spacer.style.height = nextHeight;
  }
  return target;
}

/**
 * Syncs `data-top-scroll` / `data-bottom-scroll` on the chat scroll container only
 * when the threshold crossing actually changes, avoiding redundant DOM attribute writes
 * on every streaming token or scroll frame.
 */
export function syncScrollShadowAttrs(scroller: HTMLElement): boolean {
  const distanceFromBottom =
    scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
  const wantTop = scroller.scrollTop > 1;
  const wantBottom = distanceFromBottom > 1;
  let mutated = false;

  if (wantTop) {
    if (!scroller.hasAttribute("data-top-scroll")) {
      scroller.setAttribute("data-top-scroll", "");
      mutated = true;
    }
  } else if (scroller.hasAttribute("data-top-scroll")) {
    scroller.removeAttribute("data-top-scroll");
    mutated = true;
  }

  if (wantBottom) {
    if (!scroller.hasAttribute("data-bottom-scroll")) {
      scroller.setAttribute("data-bottom-scroll", "");
      mutated = true;
    }
  } else if (scroller.hasAttribute("data-bottom-scroll")) {
    scroller.removeAttribute("data-bottom-scroll");
    mutated = true;
  }

  return mutated;
}

type ScrollMessage = { id: string; role: string };

export function createMessageScrollState() {
  return {
    dialogId: null as string | null,
    initial: true,
    tailId: null as string | null,
  };
}

export function nextMessageScroll(
  state: ReturnType<typeof createMessageScrollState>,
  dialogId: string,
  isNew: boolean,
  messages: ScrollMessage[],
): { type: "initial" | "none" } | { type: "anchor"; id: string } {
  if (state.dialogId !== dialogId) {
    state.dialogId = dialogId;
    state.initial = true;
    state.tailId = null;
  }
  if (state.initial && !isNew && messages.length === 0) return { type: "none" };
  if (state.initial && !isNew) {
    state.initial = false;
    state.tailId = messages.at(-1)?.id ?? null;
    return { type: "initial" };
  }
  state.initial = false;
  // Reverse scan: in long conversations tailId is almost always at the end,
  // avoiding O(N) forward scans + slice/reverse allocations per streamed update.
  let tailIndex = -1;
  if (state.tailId !== null) {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]!.id === state.tailId) {
        tailIndex = i;
        break;
      }
    }
  }
  const hasAppended = state.tailId === null || tailIndex >= 0;
  const startIndex = tailIndex + 1;
  state.tailId = messages.at(-1)?.id ?? null;
  if (!hasAppended) return { type: "none" };
  for (let i = messages.length - 1; i >= startIndex; i -= 1) {
    const message = messages[i]!;
    if (message.role === "user") {
      return { type: "anchor", id: message.id };
    }
  }
  return { type: "none" };
}
