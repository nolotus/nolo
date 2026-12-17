/**
 * Toolbar popup. It answers one question for the user: is this extension connected to the local
 * Nolo connector on this computer, and which protocol version are they on?
 *
 * Every string comes from `_locales` so the popup follows the browser language; the literals here are
 * only fallbacks for a missing key. The popup reads no page data and performs no actions.
 */
const t = (key, fallback, substitutions) =>
  chrome?.i18n?.getMessage?.(key, substitutions) || fallback;

const dot = document.getElementById("dot");
const state = document.getElementById("state");
const hint = document.getElementById("hint");
const host = document.getElementById("host");
const protocol = document.getElementById("protocol");
const version = document.getElementById("version");

document.getElementById("title").textContent = t("extName", "Nolo Browser Connector");
document.getElementById("label-local-connector").textContent = t("popupLocalConnector", "Local connector");
document.getElementById("label-protocol").textContent = t("popupProtocol", "Protocol");
document.getElementById("label-extension").textContent = t("popupExtensionVersion", "Extension");
document.getElementById("privacy").textContent = t(
  "popupPrivacy",
  "Page reads and actions run through the Nolo app on this computer. Cookies, passwords and profile databases are never read.",
);
// Shown until the status round-trip answers, so the popup never renders an empty line.
state.textContent = t("popupChecking", "Checking…");

function renderDisconnected(reason) {
  dot.className = "dot off";
  state.textContent = t("popupDisconnected", "Not connected");
  hint.textContent = reason || t(
    "popupDisconnectedHint",
    "Open the Nolo desktop app or run `nolo browser install` in your terminal to register the local bridge, then reopen this popup.",
  );
}

async function render() {
  try {
    const status = await chrome.runtime.sendMessage({ type: "connector_status" });
    version.textContent = status?.version ? `v${status.version}` : "—";
    host.textContent = status?.hostName || "—";
    protocol.textContent = status?.protocolVersion || "—";
    if (status?.connected) {
      dot.className = "dot ok";
      state.textContent = t("popupConnected", "Connected to the local connector");
      hint.textContent = t("popupConnectedHint", "Your local agent can work in the tabs you ask about.");
      return;
    }
    renderDisconnected();
  } catch (error) {
    renderDisconnected(t("popupStatusError", `Could not read connection status: ${String(error?.message ?? error)}`, [String(error?.message ?? error)]));
  }
}

// Standing session grants: show count when any exist and offer revoke-all.
// Grants live in chrome.storage.session; revoking clears them immediately.
async function renderSessionTrust() {
  try {
    const area = chrome?.storage?.session;
    if (!area?.get) return;
    const stored = await area.get("noloConnectorApprovalGrants");
    const list = stored?.["noloConnectorApprovalGrants"];
    const now = Date.now();
    const live = Array.isArray(list) ? list.filter((e) => e && typeof e.expiresAt === "number" && e.expiresAt > now) : [];
    const box = document.getElementById("session-trust");
    const label = document.getElementById("session-trust-label");
    const revoke = document.getElementById("revoke-trust");
    if (!box) return;
    if (live.length === 0) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    if (label) label.textContent = t("popupSessionTrust", `Session trust active for ${live.length} site control(s). They will not ask again until the browser closes.`, [String(live.length)]);
    if (revoke) {
      revoke.disabled = false;
      revoke.textContent = t("popupRevokeTrust", "Revoke session trust");
      revoke.onclick = async () => {
        if (revoke.disabled) return;
        revoke.disabled = true;
        try {
          const result = await chrome.runtime.sendMessage({ type: "revoke_session_trust" });
          if (result && result.ok === false) {
            throw new Error(String(result.error || "revoke_failed"));
          }
          box.hidden = true;
        } catch (error) {
          revoke.disabled = false;
          hint.textContent = t(
            "popupStatusError",
            `Could not revoke session trust: ${String(error?.message ?? error)}`,
            [String(error?.message ?? error)],
          );
        }
      };
    }
  } catch {}
}

void render();
void renderSessionTrust();
