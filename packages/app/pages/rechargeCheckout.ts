type CheckoutWindow = {
  open?: (url: string, target: string, features: string) => unknown;
  assignLocation?: (url: string) => void;
};

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

export const isSafeCheckoutUrl = (rawUrl: string): boolean => {
  if (typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
};

const getBrowserWindow = (): CheckoutWindow => ({
  open: globalThis.window?.open?.bind(globalThis.window),
  assignLocation: (url) => {
    globalThis.window.location.href = url;
  },
});

export const openCheckoutUrl = (
  checkoutUrl: string,
  browserWindow: CheckoutWindow = getBrowserWindow()
): boolean => {
  const trimmed = typeof checkoutUrl === "string" ? checkoutUrl.trim() : "";
  if (!isSafeCheckoutUrl(trimmed)) return false;
  const opened = browserWindow.open?.(
    trimmed,
    "_blank",
    "noopener,noreferrer"
  );
  if (!opened) browserWindow.assignLocation?.(trimmed);
  return true;
};
