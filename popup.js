/* ============================================================
   Blur Guard — Popup Logic
   Manages blur rules, communicates with content script,
   persists rules in chrome.storage.local.
   ============================================================ */

(function () {
  "use strict";

  // --- DOM References ---
  const masterToggle = document.getElementById("masterToggle");
  const persistToggle = document.getElementById("persistToggle");
  const deepBlurToggle = document.getElementById("deepBlurToggle");
  const blurInput = document.getElementById("blurInput");
  const addBtn = document.getElementById("addBtn");
  const clearAllBtn = document.getElementById("clearAllBtn");
  const ruleListEl = document.getElementById("ruleList");
  const emptyStateEl = document.getElementById("emptyState");
  const matchCountEl = document.getElementById("matchCount");
  const domainBadgeEl = document.getElementById("domainBadge");

  let currentDomain = "";
  let rules = [];

  // --- Helpers ---

  /** Storage key scoped to domain */
  function storageKey() {
    return `blurGuard_rules_${currentDomain}`;
  }

  /** Show a small toast notification */
  function showToast(message, type = "success") {
    // Remove existing toast
    const existing = document.querySelector(".toast");
    if (existing) existing.remove();

    const toast = document.createElement("div");
    toast.className = `toast ${type}`;
    toast.textContent = message;
    document.body.appendChild(toast);

    requestAnimationFrame(() => {
      toast.classList.add("show");
    });

    setTimeout(() => {
      toast.classList.remove("show");
      setTimeout(() => toast.remove(), 300);
    }, 2000);
  }

  /** Sanitize and validate input */
  function validateInput(text) {
    const trimmed = text.trim();
    if (!trimmed) {
      showToast("Please enter some text", "error");
      return null;
    }
    if (trimmed.length > 500) {
      showToast("Text is too long (max 500 chars)", "error");
      return null;
    }
    // Check for duplicate (case-insensitive)
    if (rules.some((r) => r.toLowerCase() === trimmed.toLowerCase())) {
      showToast("This rule already exists", "error");
      return null;
    }
    return trimmed;
  }

  /** Send message to content script in the active tab */
  async function sendToContent(message) {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) return null;
      return new Promise((resolve) => {
        chrome.tabs.sendMessage(tab.id, message, (response) => {
          if (chrome.runtime.lastError) {
            console.warn("[Popup] Content script not reachable:", chrome.runtime.lastError.message);
            resolve(null);
          } else {
            resolve(response);
          }
        });
      });
    } catch (err) {
      console.error("[Popup] sendToContent error:", err);
      return null;
    }
  }

  /** Save rules to storage */
  async function saveRules() {
    const key = storageKey();
    await chrome.storage.local.set({ [key]: rules });
  }

  /** Load rules from storage */
  async function loadRules() {
    const key = storageKey();
    const data = await chrome.storage.local.get([key, "blurGuard_globalEnabled", "blurGuard_persistRules", "blurGuard_deepBlur"]);
    rules = data[key] || [];

    // Load settings
    if (typeof data.blurGuard_globalEnabled === "boolean") {
      masterToggle.checked = data.blurGuard_globalEnabled;
    }
    if (typeof data.blurGuard_persistRules === "boolean") {
      persistToggle.checked = data.blurGuard_persistRules;
    }
    if (typeof data.blurGuard_deepBlur === "boolean") {
      deepBlurToggle.checked = data.blurGuard_deepBlur;
    }
  }

  /** Render the rule list */
  function renderRules(matchCounts = {}) {
    ruleListEl.innerHTML = "";

    if (rules.length === 0) {
      emptyStateEl.classList.remove("hidden");
      matchCountEl.textContent = "0 matches found";
      return;
    }

    emptyStateEl.classList.add("hidden");

    let totalMatches = 0;

    rules.forEach((ruleText) => {
      const count = matchCounts[ruleText.toLowerCase()] || 0;
      totalMatches += count;

      const li = document.createElement("li");
      li.className = "rule-item";

      const textSpan = document.createElement("span");
      textSpan.className = "rule-text";
      textSpan.textContent = ruleText;
      textSpan.title = ruleText;

      const countSpan = document.createElement("span");
      countSpan.className = "rule-count";
      countSpan.textContent = `${count}`;

      const removeBtn = document.createElement("button");
      removeBtn.className = "rule-remove";
      removeBtn.title = "Remove rule";
      removeBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 14 14" fill="none">
        <path d="M3.5 3.5l7 7M10.5 3.5l-7 7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
      </svg>`;
      removeBtn.addEventListener("click", () => removeRule(ruleText));

      li.appendChild(textSpan);
      li.appendChild(countSpan);
      li.appendChild(removeBtn);
      ruleListEl.appendChild(li);
    });

    matchCountEl.textContent = `${totalMatches} match${totalMatches !== 1 ? "es" : ""} found`;
  }

  /** Request match counts from content script */
  async function refreshCounts() {
    const response = await sendToContent({ action: "GET_STATS" });
    renderRules(response?.counts || {});
  }

  // --- Actions ---

  async function addRule(text) {
    const validated = validateInput(text);
    if (!validated) return;

    rules.push(validated);
    await saveRules();

    await sendToContent({ action: "ADD_RULE", text: validated });
    blurInput.value = "";
    blurInput.focus();

    showToast(`"${validated}" added`);

    // Small delay to let content script process, then refresh counts
    setTimeout(() => refreshCounts(), 150);
  }

  async function removeRule(ruleText) {
    rules = rules.filter((r) => r.toLowerCase() !== ruleText.toLowerCase());
    await saveRules();

    await sendToContent({ action: "REMOVE_RULE", text: ruleText });
    showToast(`"${ruleText}" removed`);
    refreshCounts();
  }

  async function clearAll() {
    if (rules.length === 0) return;
    if (!confirm("Remove all blur rules for this site?")) return;

    rules = [];
    await saveRules();
    await sendToContent({ action: "CLEAR_ALL" });
    showToast("All rules cleared");
    renderRules({});
  }

  async function toggleBlur(enabled) {
    await chrome.storage.local.set({ blurGuard_globalEnabled: enabled });
    await sendToContent({ action: "TOGGLE_BLUR", enabled });
  }

  async function togglePersist(persist) {
    await chrome.storage.local.set({ blurGuard_persistRules: persist });
    if (!persist) {
      showToast("Rules will clear on browser restart");
    } else {
      showToast("Rules will persist across sessions");
    }
  }

  async function toggleDeepBlur(deep) {
    await chrome.storage.local.set({ blurGuard_deepBlur: deep });
    await sendToContent({ action: "SET_DEEP_BLUR", deep });
    showToast(deep ? "Deep blur enabled" : "Light blur restored");
  }

  // --- Event Listeners ---

  addBtn.addEventListener("click", () => addRule(blurInput.value));

  blurInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      addRule(blurInput.value);
    }
  });

  clearAllBtn.addEventListener("click", clearAll);

  masterToggle.addEventListener("change", () => {
    toggleBlur(masterToggle.checked);
  });

  persistToggle.addEventListener("change", () => {
    togglePersist(persistToggle.checked);
  });

  deepBlurToggle.addEventListener("change", () => {
    toggleDeepBlur(deepBlurToggle.checked);
  });

  // --- Initialization ---

  async function init() {
    // Get current domain from background
    try {
      const response = await chrome.runtime.sendMessage({ action: "GET_ACTIVE_TAB_URL" });
      currentDomain = response?.domain || "unknown";
    } catch {
      currentDomain = "unknown";
    }

    domainBadgeEl.textContent = currentDomain;
    domainBadgeEl.title = currentDomain;

    await loadRules();

    // Send all current rules to content script (in case page was loaded before popup opened)
    await sendToContent({ action: "INIT_RULES", rules, enabled: masterToggle.checked, deep: deepBlurToggle.checked });

    // Render with counts
    refreshCounts();

    // Focus the input
    blurInput.focus();
  }

  init();
})();
