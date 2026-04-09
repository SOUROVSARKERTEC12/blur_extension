/* ============================================================
   Blur Guard - Popup Logic
   Manages blur rules, communicates with content script,
   and persists rules in local/session storage.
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

  function storageKey() {
    return `blurGuard_rules_${currentDomain}`;
  }

  async function getRuleStorageArea() {
    const data = await chrome.storage.local.get(["blurGuard_persistRules"]);
    const persist = data.blurGuard_persistRules !== false;
    if (!persist && chrome.storage.session) {
      return chrome.storage.session;
    }
    return chrome.storage.local;
  }

  function showToast(message, type = "success") {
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
    if (rules.some((r) => r.toLowerCase() === trimmed.toLowerCase())) {
      showToast("This rule already exists", "error");
      return null;
    }
    return trimmed;
  }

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

  async function saveRules() {
    const key = storageKey();
    const store = await getRuleStorageArea();
    await store.set({ [key]: rules });
  }

  async function loadRules() {
    const key = storageKey();
    const settings = await chrome.storage.local.get([
      "blurGuard_globalEnabled",
      "blurGuard_persistRules",
      "blurGuard_deepBlur",
    ]);

    if (typeof settings.blurGuard_globalEnabled === "boolean") {
      masterToggle.checked = settings.blurGuard_globalEnabled;
    }
    if (typeof settings.blurGuard_persistRules === "boolean") {
      persistToggle.checked = settings.blurGuard_persistRules;
    }
    if (typeof settings.blurGuard_deepBlur === "boolean") {
      deepBlurToggle.checked = settings.blurGuard_deepBlur;
    }

    const store = await getRuleStorageArea();
    const ruleData = await store.get([key]);
    rules = ruleData[key] || [];
  }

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
    const key = storageKey();
    const hasSessionStore = Boolean(chrome.storage.session);

    await chrome.storage.local.set({ blurGuard_persistRules: persist });

    if (persist) {
      await chrome.storage.local.set({ [key]: rules });
      if (hasSessionStore) {
        await chrome.storage.session.remove([key]);
      }
      showToast("Rules will persist across sessions");
    } else {
      if (hasSessionStore) {
        await chrome.storage.session.set({ [key]: rules });
      }
      await chrome.storage.local.remove([key]);
      showToast("Rules will clear on browser restart");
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
    try {
      const response = await chrome.runtime.sendMessage({ action: "GET_ACTIVE_TAB_URL" });
      currentDomain = response?.domain || "unknown";
    } catch {
      currentDomain = "unknown";
    }

    domainBadgeEl.textContent = currentDomain;
    domainBadgeEl.title = currentDomain;

    await loadRules();

    await sendToContent({
      action: "INIT_RULES",
      rules,
      enabled: masterToggle.checked,
      deep: deepBlurToggle.checked,
    });

    refreshCounts();
    blurInput.focus();
  }

  init();
})();
