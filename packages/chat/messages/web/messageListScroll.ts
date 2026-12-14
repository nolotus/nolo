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
  const tailIndex =
    state.tailId === null
      ? -1
      : messages.findIndex((message) => message.id === state.tailId);
  const appended =
    state.tailId !== null && tailIndex < 0 ? [] : messages.slice(tailIndex + 1);
  state.tailId = messages.at(-1)?.id ?? null;
  const user = [...appended]
    .reverse()
    .find((message) => message.role === "user");
  return user ? { type: "anchor", id: user.id } : { type: "none" };
}
