/* ============================================================
   Blur Guard — Background Service Worker
   Handles install, keyboard shortcuts, and badge updates.
   ============================================================ */

// --- On Install ---
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    // Set default settings
    chrome.storage.local.set({
      blurGuard_globalEnabled: true,
      blurGuard_persistRules: true, // default: persist across sessions
    });
    console.log("[Blur Guard] Extension installed. Defaults set.");
  }
});

// --- Keyboard Shortcut (Alt+B) ---
chrome.commands.onCommand.addListener(async (command) => {
  if (command === "toggle-blur") {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) return;

      chrome.tabs.sendMessage(tab.id, { action: "TOGGLE_BLUR" }, (response) => {
        if (chrome.runtime.lastError) {
          console.warn("[Blur Guard] Could not toggle — content script not loaded on this page.");
          return;
        }
        updateBadge(tab.id, response?.enabled);
      });
    } catch (err) {
      console.error("[Blur Guard] Toggle error:", err);
    }
  }
});

// --- Badge Update ---
function updateBadge(tabId, enabled) {
  if (typeof enabled === "boolean") {
    chrome.action.setBadgeText({
      tabId,
      text: enabled ? "ON" : "OFF",
    });
    chrome.action.setBadgeBackgroundColor({
      tabId,
      color: enabled ? "#6C5CE7" : "#636e72",
    });
  }
}

// --- Listen for badge update requests from content script ---
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === "UPDATE_BADGE" && sender.tab?.id) {
    updateBadge(sender.tab.id, msg.enabled);
    const countText = msg.count > 0 ? String(msg.count) : "";
    if (msg.enabled && msg.count !== undefined) {
      chrome.action.setBadgeText({ tabId: sender.tab.id, text: countText || "ON" });
      chrome.action.setBadgeBackgroundColor({ tabId: sender.tab.id, color: "#6C5CE7" });
    }
  }

  if (msg.action === "GET_ACTIVE_TAB_URL") {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0]) {
        try {
          const url = new URL(tabs[0].url);
          sendResponse({ domain: url.hostname });
        } catch {
          sendResponse({ domain: "" });
        }
      } else {
        sendResponse({ domain: "" });
      }
    });
    return true; // async sendResponse
  }
});
