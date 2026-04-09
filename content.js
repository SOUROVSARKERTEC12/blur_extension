/* ============================================================
   Blur Guard - Content Script
   Core engine: DOM traversal, text/image matching, blur
   application, MutationObserver, and message handling.
   ============================================================ */

(function () {
  "use strict";

  // --- State ---
  let blurRules = []; // Array of lowercase strings
  let originalRules = []; // Array of original-case strings
  let isEnabled = true;
  let isDeepBlur = false;
  let isPersistRules = true;
  let observer = null;
  let debounceTimer = null;
  let combinedRuleRegex = null;
  let ruleSet = new Set();

  // Tracking for un-blur
  const BLUR_TEXT_CLASS = "blur-guard-text";
  const BLUR_IMG_CLASS = "blur-guard-img";
  const DATA_ATTR = "data-blur-guard-rule";
  const DISABLED_CLASS = "blur-guard-disabled";
  const DEEP_CLASS = "blur-guard-deep";

  // Tags to skip when scanning text
  const SKIP_TAGS = new Set([
    "SCRIPT",
    "STYLE",
    "NOSCRIPT",
    "TEXTAREA",
    "INPUT",
    "SELECT",
    "OPTION",
    "CODE",
    "PRE",
    "SVG",
    "CANVAS",
    "IFRAME",
    "OBJECT",
    "EMBED",
  ]);

  // --- Utility: Escape special regex characters ---
  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  // --- Utility: Normalize whitespace ---
  function normalizeText(str) {
    return str.replace(/\s+/g, " ");
  }

  // --- Utility: Check if element is editable ---
  function isEditable(el) {
    if (!el || !el.getAttribute) return false;
    return (
      el.isContentEditable ||
      el.getAttribute("contenteditable") === "true" ||
      el.getAttribute("role") === "textbox"
    );
  }

  // --- Utility: Check if node should be skipped ---
  function shouldSkipNode(node) {
    let current = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
    while (current && current !== document.body) {
      if (SKIP_TAGS.has(current.tagName)) return true;
      if (isEditable(current)) return true;
      if (current.classList?.contains(BLUR_TEXT_CLASS)) return true;
      current = current.parentElement;
    }
    return false;
  }

  function rebuildRuleMatcher() {
    ruleSet = new Set(blurRules);

    if (blurRules.length === 0) {
      combinedRuleRegex = null;
      return;
    }

    // Prefer longer matches first (for overlapping rules like "cat" and "caterpillar")
    const sortedRules = [...ruleSet].sort((a, b) => b.length - a.length);
    const pattern = sortedRules.map((rule) => escapeRegex(rule)).join("|");
    combinedRuleRegex = new RegExp(`(${pattern})`, "gi");
  }

  function updateRules(nextRules, nextOriginalRules = nextRules) {
    blurRules = (nextRules || []).map((rule) => String(rule).toLowerCase());
    originalRules = nextOriginalRules || [];
    rebuildRuleMatcher();
  }

  function setEnabledState(nextEnabled) {
    isEnabled = nextEnabled;
    if (isEnabled) {
      document.body.classList.remove(DISABLED_CLASS);
    } else {
      document.body.classList.add(DISABLED_CLASS);
    }
  }

  function setDeepBlurState(nextDeep) {
    isDeepBlur = nextDeep;
    if (isDeepBlur) {
      document.body.classList.add(DEEP_CLASS);
    } else {
      document.body.classList.remove(DEEP_CLASS);
    }
  }

  async function getRuleStorageArea() {
    if (!isPersistRules && chrome.storage.session) {
      return chrome.storage.session;
    }
    return chrome.storage.local;
  }

  async function getRulesForDomain(domain) {
    const key = `blurGuard_rules_${domain}`;
    const rulesStore = await getRuleStorageArea();
    const ruleData = await rulesStore.get([key]);
    return ruleData[key] || [];
  }

  // ============================================================
  // TEXT BLURRING
  // ============================================================

  function hasRuleMatch(text) {
    for (let i = 0; i < blurRules.length; i++) {
      if (text.includes(blurRules[i])) return true;
    }
    return false;
  }

  /**
   * Walk a subtree once and blur matching text nodes.
   * @param {Node} root - The root element to scan.
   */
  function blurTextInSubtree(root) {
    if (!root || !combinedRuleRegex || blurRules.length === 0) return;

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (shouldSkipNode(node)) return NodeFilter.FILTER_REJECT;
        if (!node.textContent) return NodeFilter.FILTER_SKIP;

        const lowered = normalizeText(node.textContent.toLowerCase());
        return hasRuleMatch(lowered) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    });

    const textNodes = [];
    while (walker.nextNode()) {
      textNodes.push(walker.currentNode);
    }

    // Process from last to first to avoid offset issues
    for (let i = textNodes.length - 1; i >= 0; i--) {
      wrapTextNode(textNodes[i]);
    }
  }

  /**
   * Split a text node and wrap matched portions in blur spans.
   */
  function wrapTextNode(textNode) {
    const parent = textNode.parentNode;
    if (!parent || !combinedRuleRegex) return;

    const text = textNode.textContent;
    const parts = text.split(combinedRuleRegex);

    if (parts.length <= 1) return;

    const frag = document.createDocumentFragment();

    parts.forEach((part) => {
      const lowerPart = part.toLowerCase();
      if (ruleSet.has(lowerPart)) {
        const span = document.createElement("span");
        span.className = BLUR_TEXT_CLASS;
        span.setAttribute(DATA_ATTR, lowerPart);
        span.textContent = part;
        frag.appendChild(span);
      } else if (part) {
        frag.appendChild(document.createTextNode(part));
      }
    });

    parent.replaceChild(frag, textNode);
  }

  // ============================================================
  // IMAGE BLURRING
  // ============================================================

  /**
   * Scan images/media and likely background-image elements in a subtree.
   */
  function blurImagesInSubtree(root) {
    if (!root || blurRules.length === 0) return;

    const candidates = new Set();

    if (root.nodeType === Node.ELEMENT_NODE) {
      candidates.add(root);
    }

    if (root.querySelectorAll) {
      root
        .querySelectorAll("img, video, picture, svg, [role='img'], [style*='background-image'], [style*='background:']")
        .forEach((el) => candidates.add(el));
    }

    candidates.forEach((el) => {
      if (!(el instanceof Element)) return;

      blurRules.forEach((ruleText) => {
        const appliedRules = (el.getAttribute(DATA_ATTR) || "").split(",").filter(Boolean);
        if (el.classList.contains(BLUR_IMG_CLASS) && appliedRules.includes(ruleText)) {
          return;
        }

        if (doesImageMatch(el, ruleText) || doesBackgroundImageMatch(el, ruleText)) {
          applyImageBlur(el, ruleText);
        }
      });
    });
  }

  /**
   * Check if an image/media element matches a blur rule.
   */
  function doesImageMatch(el, ruleText) {
    const targets = [];

    if (el.getAttribute("title")) targets.push(el.getAttribute("title"));
    if (el.getAttribute("alt")) targets.push(el.getAttribute("alt"));
    if (el.getAttribute("aria-label")) targets.push(el.getAttribute("aria-label"));

    ["data-caption", "data-title", "data-alt", "data-description"].forEach((attr) => {
      const val = el.getAttribute(attr);
      if (val) targets.push(val);
    });

    const src = el.getAttribute("src") || el.currentSrc || "";
    if (src) {
      try {
        const filename = decodeURIComponent(src.split("/").pop().split("?")[0].split("#")[0]);
        targets.push(filename);
      } catch {
        targets.push(src.split("/").pop());
      }
    }

    const srcset = el.getAttribute("srcset");
    if (srcset) {
      srcset.split(",").forEach((entry) => {
        const url = entry.trim().split(/\s+/)[0];
        if (url) {
          try {
            targets.push(decodeURIComponent(url.split("/").pop().split("?")[0]));
          } catch {
            targets.push(url.split("/").pop());
          }
        }
      });
    }

    if (el.tagName === "VIDEO") {
      const poster = el.getAttribute("poster");
      if (poster) targets.push(poster.split("/").pop());
    }

    const figure = el.closest("figure");
    if (figure) {
      const caption = figure.querySelector("figcaption");
      if (caption) targets.push(caption.textContent);
    }

    if (el.tagName === "svg" || el.tagName === "SVG") {
      const svgTitle = el.querySelector("title");
      const svgDesc = el.querySelector("desc");
      if (svgTitle) targets.push(svgTitle.textContent);
      if (svgDesc) targets.push(svgDesc.textContent);
    }

    if (el.tagName === "PICTURE") {
      el.querySelectorAll("source").forEach((source) => {
        const sSrcset = source.getAttribute("srcset");
        if (sSrcset) {
          sSrcset.split(",").forEach((entry) => {
            const url = entry.trim().split(/\s+/)[0];
            if (url) targets.push(url.split("/").pop());
          });
        }
      });
    }

    const parentPicture = el.closest("picture");
    if (parentPicture && parentPicture !== el) {
      parentPicture.querySelectorAll("source").forEach((source) => {
        const sSrcset = source.getAttribute("srcset");
        if (sSrcset) {
          sSrcset.split(",").forEach((entry) => {
            const url = entry.trim().split(/\s+/)[0];
            if (url) targets.push(url.split("/").pop());
          });
        }
      });
    }

    return targets.some((t) => normalizeText(t.toLowerCase()).includes(ruleText));
  }

  function doesBackgroundImageMatch(el, ruleText) {
    if (!el || !el.getAttribute) return false;

    const inlineStyle = (el.getAttribute("style") || "").toLowerCase();
    if (!inlineStyle.includes("background")) return false;

    let bgImage = "";
    try {
      bgImage = getComputedStyle(el).backgroundImage;
    } catch {
      return false;
    }

    if (!bgImage || bgImage === "none") return false;

    const textToCheck = [
      el.getAttribute("title"),
      el.getAttribute("alt"),
      el.getAttribute("aria-label"),
    ].filter(Boolean);

    const urlMatch = bgImage.match(/url\(["']?([^"')]+)["']?\)/);
    if (urlMatch && urlMatch[1]) {
      try {
        textToCheck.push(decodeURIComponent(urlMatch[1].split("/").pop().split("?")[0]));
      } catch {
        textToCheck.push(urlMatch[1].split("/").pop());
      }
    }

    return textToCheck.some((t) => normalizeText(t.toLowerCase()).includes(ruleText));
  }

  /**
   * Apply blur to an image/media element.
   */
  function applyImageBlur(el, ruleText) {
    el.classList.add(BLUR_IMG_CLASS);
    const existing = el.getAttribute(DATA_ATTR) || "";
    const rules = existing ? existing.split(",") : [];
    if (!rules.includes(ruleText)) {
      rules.push(ruleText);
      el.setAttribute(DATA_ATTR, rules.join(","));
    }
  }

  // ============================================================
  // SHADOW DOM TRAVERSAL
  // ============================================================

  function scanShadowRoots(root) {
    if (!root.querySelectorAll) return;

    const allElements = root.querySelectorAll("*");
    allElements.forEach((el) => {
      if (el.shadowRoot) {
        blurTextInSubtree(el.shadowRoot);
        blurImagesInSubtree(el.shadowRoot);
        scanShadowRoots(el.shadowRoot);
      }
    });
  }

  // ============================================================
  // FULL SCAN
  // ============================================================

  /**
   * Run a full scan once for all rules.
   */
  function fullScan() {
    if (!isEnabled || blurRules.length === 0) return;

    blurTextInSubtree(document.body);
    blurImagesInSubtree(document.body);
    scanShadowRoots(document.body);
  }

  /**
   * Scan a specific subtree for all rules.
   */
  function scanSubtree(root) {
    if (!isEnabled || !root || blurRules.length === 0) return;

    blurTextInSubtree(root);
    blurImagesInSubtree(root);
    scanShadowRoots(root);
  }

  // ============================================================
  // UN-BLUR
  // ============================================================

  /**
   * Remove blur for a specific rule.
   */
  function unblurRule(ruleText) {
    const lowerRule = ruleText.toLowerCase();

    const blurredSpans = document.querySelectorAll(
      `.${BLUR_TEXT_CLASS}[${DATA_ATTR}="${CSS.escape(lowerRule)}"]`
    );

    blurredSpans.forEach((span) => {
      const parent = span.parentNode;
      if (!parent) return;

      const textNode = document.createTextNode(span.textContent);
      parent.replaceChild(textNode, span);
      parent.normalize();
    });

    const blurredImages = document.querySelectorAll(`.${BLUR_IMG_CLASS}[${DATA_ATTR}]`);
    blurredImages.forEach((el) => {
      const rulesStr = el.getAttribute(DATA_ATTR) || "";
      const rulesArr = rulesStr.split(",").filter((r) => r !== lowerRule);

      if (rulesArr.length === 0) {
        el.classList.remove(BLUR_IMG_CLASS);
        el.removeAttribute(DATA_ATTR);
      } else {
        el.setAttribute(DATA_ATTR, rulesArr.join(","));
      }
    });
  }

  /**
   * Remove all blurs and restore plain nodes.
   */
  function clearAllBlurs() {
    document.querySelectorAll(`.${BLUR_TEXT_CLASS}`).forEach((span) => {
      const parent = span.parentNode;
      if (!parent) return;
      const textNode = document.createTextNode(span.textContent);
      parent.replaceChild(textNode, span);
      parent.normalize();
    });

    document.querySelectorAll(`.${BLUR_IMG_CLASS}`).forEach((el) => {
      el.classList.remove(BLUR_IMG_CLASS);
      el.removeAttribute(DATA_ATTR);
    });
  }

  // ============================================================
  // MATCH COUNTING
  // ============================================================

  function getMatchCounts() {
    const counts = {};

    blurRules.forEach((ruleText) => {
      const textMatches = document.querySelectorAll(
        `.${BLUR_TEXT_CLASS}[${DATA_ATTR}="${CSS.escape(ruleText)}"]`
      ).length;

      let imgCount = 0;
      document.querySelectorAll(`.${BLUR_IMG_CLASS}[${DATA_ATTR}]`).forEach((el) => {
        const rulesStr = el.getAttribute(DATA_ATTR) || "";
        if (rulesStr.split(",").includes(ruleText)) imgCount++;
      });

      counts[ruleText] = textMatches + imgCount;
    });

    return counts;
  }

  // ============================================================
  // MUTATION OBSERVER
  // ============================================================

  function startObserver() {
    if (observer) observer.disconnect();

    observer = new MutationObserver((mutations) => {
      if (!isEnabled) return;

      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        const addedNodes = new Set();

        mutations.forEach((mutation) => {
          mutation.addedNodes.forEach((node) => {
            if (node.nodeType === Node.ELEMENT_NODE && !node.classList?.contains(BLUR_TEXT_CLASS)) {
              addedNodes.add(node);
            }
          });

          if (mutation.type === "characterData" && mutation.target.parentElement) {
            addedNodes.add(mutation.target.parentElement);
          }
        });

        addedNodes.forEach((node) => {
          if (document.body.contains(node)) {
            scanSubtree(node);
          }
        });
      }, 100);
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  // ============================================================
  // SPA NAVIGATION DETECTION
  // ============================================================

  let lastUrl = location.href;
  let urlPollInterval = null;

  function setupSPADetection() {
    window.addEventListener("popstate", () => {
      handleNavigation();
    });

    window.addEventListener("hashchange", () => {
      handleNavigation();
    });

    // Content scripts cannot reliably intercept page-level history methods in isolated world.
    urlPollInterval = setInterval(() => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        handleNavigation();
      }
    }, 500);
  }

  function handleNavigation() {
    lastUrl = location.href;

    setTimeout(() => {
      clearAllBlurs();
      if (isEnabled && blurRules.length > 0) {
        fullScan();
      }
    }, 300);
  }

  // ============================================================
  // MESSAGE HANDLING
  // ============================================================

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    switch (msg.action) {
      case "INIT_RULES": {
        updateRules(msg.rules || [], msg.rules || []);
        setEnabledState(msg.enabled !== false);
        setDeepBlurState(msg.deep === true);

        clearAllBlurs();
        if (isEnabled && blurRules.length > 0) {
          fullScan();
        }

        sendResponse({ ok: true, counts: getMatchCounts() });
        break;
      }

      case "ADD_RULE": {
        const newRule = String(msg.text || "").toLowerCase();
        if (newRule && !blurRules.includes(newRule)) {
          const nextOriginalRules = [...originalRules, msg.text];
          updateRules([...blurRules, newRule], nextOriginalRules);
        }

        if (isEnabled) {
          blurTextInSubtree(document.body);
          blurImagesInSubtree(document.body);
          scanShadowRoots(document.body);
        }

        chrome.runtime
          .sendMessage({
            action: "UPDATE_BADGE",
            enabled: isEnabled,
            count: blurRules.length,
          })
          .catch(() => {});

        sendResponse({ ok: true, counts: getMatchCounts() });
        break;
      }

      case "REMOVE_RULE": {
        const removeRule = String(msg.text || "").toLowerCase();
        const nextOriginalRules = originalRules.filter((r) => r.toLowerCase() !== removeRule);
        updateRules(
          blurRules.filter((r) => r !== removeRule),
          nextOriginalRules
        );

        unblurRule(removeRule);

        chrome.runtime
          .sendMessage({
            action: "UPDATE_BADGE",
            enabled: isEnabled,
            count: blurRules.length,
          })
          .catch(() => {});

        sendResponse({ ok: true, counts: getMatchCounts() });
        break;
      }

      case "TOGGLE_BLUR": {
        if (typeof msg.enabled === "boolean") {
          setEnabledState(msg.enabled);
        } else {
          setEnabledState(!isEnabled);
        }

        if (isEnabled) {
          fullScan();
        } else {
          // Restore page structure when disabled to avoid lingering wrappers.
          clearAllBlurs();
        }

        chrome.runtime
          .sendMessage({
            action: "UPDATE_BADGE",
            enabled: isEnabled,
            count: blurRules.length,
          })
          .catch(() => {});

        sendResponse({ ok: true, enabled: isEnabled });
        break;
      }

      case "CLEAR_ALL": {
        updateRules([], []);
        clearAllBlurs();

        chrome.runtime
          .sendMessage({
            action: "UPDATE_BADGE",
            enabled: isEnabled,
            count: 0,
          })
          .catch(() => {});

        sendResponse({ ok: true });
        break;
      }

      case "GET_STATS": {
        sendResponse({ counts: getMatchCounts() });
        break;
      }

      case "SET_DEEP_BLUR": {
        setDeepBlurState(msg.deep === true);
        sendResponse({ ok: true, deep: isDeepBlur });
        break;
      }

      default:
        sendResponse({ ok: false, error: "Unknown action" });
    }

    return true;
  });

  // ============================================================
  // AUTO-INIT ON PAGE LOAD
  // ============================================================

  async function autoInit() {
    try {
      const domain = window.location.hostname;

      const settings = await chrome.storage.local.get([
        "blurGuard_globalEnabled",
        "blurGuard_persistRules",
        "blurGuard_deepBlur",
      ]);

      isPersistRules = settings.blurGuard_persistRules !== false;
      const globalEnabled = settings.blurGuard_globalEnabled !== false;
      const savedRules = await getRulesForDomain(domain);

      setEnabledState(globalEnabled);
      setDeepBlurState(settings.blurGuard_deepBlur === true);
      updateRules(savedRules, savedRules);

      if (savedRules.length > 0 && globalEnabled) {
        fullScan();

        chrome.runtime
          .sendMessage({
            action: "UPDATE_BADGE",
            enabled: true,
            count: blurRules.length,
          })
          .catch(() => {});
      }
    } catch (err) {
      console.warn("[Blur Guard] Auto-init error:", err);
    }
  }

  // Listen for storage changes (sync across tabs)
  chrome.storage.onChanged.addListener(async (changes, area) => {
    const domain = window.location.hostname;
    const key = `blurGuard_rules_${domain}`;

    if (area === "local") {
      if (changes.blurGuard_globalEnabled) {
        setEnabledState(changes.blurGuard_globalEnabled.newValue !== false);
        if (isEnabled) {
          fullScan();
        } else {
          clearAllBlurs();
        }
      }

      if (changes.blurGuard_deepBlur) {
        setDeepBlurState(changes.blurGuard_deepBlur.newValue === true);
      }

      if (changes.blurGuard_persistRules) {
        isPersistRules = changes.blurGuard_persistRules.newValue !== false;
        const newRules = await getRulesForDomain(domain);
        updateRules(newRules, newRules);
        clearAllBlurs();
        if (isEnabled) fullScan();
      }
    }

    if ((area === "local" || area === "session") && changes[key]) {
      const relevantChange = (area === "local" && isPersistRules) || (area === "session" && !isPersistRules);
      if (!relevantChange) return;

      const newRules = changes[key].newValue || [];
      updateRules(newRules, newRules);
      clearAllBlurs();
      if (isEnabled) fullScan();
    }
  });

  // --- Bootstrap ---
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      autoInit();
      startObserver();
      setupSPADetection();
    });
  } else {
    autoInit();
    startObserver();
    setupSPADetection();
  }
})();
