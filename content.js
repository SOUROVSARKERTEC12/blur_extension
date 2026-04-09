/* ============================================================
   Blur Guard — Content Script
   Core engine: DOM traversal, text/image matching, blur
   application, MutationObserver, and message handling.
   ============================================================ */

(function () {
  "use strict";

  // --- State ---
  let blurRules = [];          // Array of lowercase strings
  let originalRules = [];      // Array of original-case strings
  let isEnabled = true;
  let isDeepBlur = false;
  let observer = null;
  let debounceTimer = null;

  // Tracking for un-blur
  const BLUR_TEXT_CLASS = "blur-guard-text";
  const BLUR_IMG_CLASS = "blur-guard-img";
  const DATA_ATTR = "data-blur-guard-rule";
  const DISABLED_CLASS = "blur-guard-disabled";
  const DEEP_CLASS = "blur-guard-deep";

  // Tags to skip when scanning text
  const SKIP_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "INPUT",
    "SELECT", "OPTION", "CODE", "PRE", "SVG", "CANVAS",
    "IFRAME", "OBJECT", "EMBED",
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
      // Don't re-process already blurred nodes
      if (current.classList?.contains(BLUR_TEXT_CLASS)) return true;
      current = current.parentElement;
    }
    return false;
  }

  // ============================================================
  // TEXT BLURRING
  // ============================================================

  /**
   * Walk a subtree and blur matching text nodes.
   * @param {Node} root - The root element to scan.
   * @param {string} ruleText - Lowercase rule text to match.
   */
  function blurTextInSubtree(root, ruleText) {
    if (!root || !ruleText) return;

    const regex = new RegExp(`(${escapeRegex(ruleText)})`, "gi");
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (shouldSkipNode(node)) return NodeFilter.FILTER_REJECT;
        if (!node.textContent || !normalizeText(node.textContent.toLowerCase()).includes(ruleText)) {
          return NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    const textNodes = [];
    while (walker.nextNode()) {
      textNodes.push(walker.currentNode);
    }

    // Process from last to first to avoid offset issues
    for (let i = textNodes.length - 1; i >= 0; i--) {
      wrapTextNode(textNodes[i], regex, ruleText);
    }
  }

  /**
   * Split a text node and wrap matched portions in blur spans.
   */
  function wrapTextNode(textNode, regex, ruleText) {
    const parent = textNode.parentNode;
    if (!parent) return;

    const text = textNode.textContent;
    const parts = text.split(regex);

    if (parts.length <= 1) return; // No match

    const frag = document.createDocumentFragment();

    parts.forEach((part) => {
      if (part.toLowerCase() === ruleText) {
        const span = document.createElement("span");
        span.className = BLUR_TEXT_CLASS;
        span.setAttribute(DATA_ATTR, ruleText);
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
   * Scan all images (and media) in a subtree for matching attributes.
   */
  function blurImagesInSubtree(root, ruleText) {
    if (!root || !ruleText) return;

    // --- <img> elements ---
    const imgs = root.querySelectorAll
      ? root.querySelectorAll("img, video, picture, svg, [role='img']")
      : [];

    imgs.forEach((el) => {
      if (el.classList.contains(BLUR_IMG_CLASS) && el.getAttribute(DATA_ATTR)?.includes(ruleText)) {
        return; // Already blurred for this rule
      }
      if (doesImageMatch(el, ruleText)) {
        applyImageBlur(el, ruleText);
      }
    });

    // --- Elements with CSS background-image ---
    scanBackgroundImages(root, ruleText);
  }

  /**
   * Check if an image/media element matches a blur rule.
   */
  function doesImageMatch(el, ruleText) {
    const targets = [];

    // Standard attributes
    if (el.getAttribute("title")) targets.push(el.getAttribute("title"));
    if (el.getAttribute("alt")) targets.push(el.getAttribute("alt"));
    if (el.getAttribute("aria-label")) targets.push(el.getAttribute("aria-label"));

    // Data attributes
    ["data-caption", "data-title", "data-alt", "data-description"].forEach((attr) => {
      const val = el.getAttribute(attr);
      if (val) targets.push(val);
    });

    // Source filename
    const src = el.getAttribute("src") || el.currentSrc || "";
    if (src) {
      try {
        const filename = decodeURIComponent(src.split("/").pop().split("?")[0].split("#")[0]);
        targets.push(filename);
      } catch {
        targets.push(src.split("/").pop());
      }
    }

    // srcset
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

    // Video poster
    if (el.tagName === "VIDEO") {
      const poster = el.getAttribute("poster");
      if (poster) targets.push(poster.split("/").pop());
    }

    // Figcaption (nearest)
    const figure = el.closest("figure");
    if (figure) {
      const caption = figure.querySelector("figcaption");
      if (caption) targets.push(caption.textContent);
    }

    // SVG <title> and <desc>
    if (el.tagName === "svg" || el.tagName === "SVG") {
      const svgTitle = el.querySelector("title");
      const svgDesc = el.querySelector("desc");
      if (svgTitle) targets.push(svgTitle.textContent);
      if (svgDesc) targets.push(svgDesc.textContent);
    }

    // <picture> → check all <source> elements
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

    // Check parent <picture> if current is <img> inside one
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

    // Test any match
    return targets.some((t) => normalizeText(t.toLowerCase()).includes(ruleText));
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

  /**
   * Scan elements with CSS background-image.
   */
  function scanBackgroundImages(root, ruleText) {
    // Only scan direct descendants with common selectors for perf
    const candidates = root.querySelectorAll
      ? root.querySelectorAll("[style*='background'], [class]")
      : [];

    candidates.forEach((el) => {
      if (el.classList.contains(BLUR_IMG_CLASS)) return;

      let bgImage = "";
      try {
        bgImage = getComputedStyle(el).backgroundImage;
      } catch {
        return;
      }

      if (!bgImage || bgImage === "none") return;

      // Check associated text attributes
      const textToCheck = [
        el.getAttribute("title"),
        el.getAttribute("alt"),
        el.getAttribute("aria-label"),
      ].filter(Boolean);

      // Also extract filename from background url
      const urlMatch = bgImage.match(/url\(["']?([^"')]+)["']?\)/);
      if (urlMatch && urlMatch[1]) {
        try {
          textToCheck.push(decodeURIComponent(urlMatch[1].split("/").pop().split("?")[0]));
        } catch {
          textToCheck.push(urlMatch[1].split("/").pop());
        }
      }

      if (textToCheck.some((t) => normalizeText(t.toLowerCase()).includes(ruleText))) {
        applyImageBlur(el, ruleText);
      }
    });
  }

  // ============================================================
  // SHADOW DOM TRAVERSAL
  // ============================================================

  function scanShadowRoots(root, ruleText) {
    if (!root.querySelectorAll) return;

    const allElements = root.querySelectorAll("*");
    allElements.forEach((el) => {
      if (el.shadowRoot) {
        // Open shadow root — we can access it
        blurTextInSubtree(el.shadowRoot, ruleText);
        blurImagesInSubtree(el.shadowRoot, ruleText);
        scanShadowRoots(el.shadowRoot, ruleText); // Recursive
      }
    });
  }

  // ============================================================
  // FULL SCAN
  // ============================================================

  /**
   * Run a full scan of the document for all rules.
   */
  function fullScan() {
    if (!isEnabled) return;

    blurRules.forEach((ruleText) => {
      blurTextInSubtree(document.body, ruleText);
      blurImagesInSubtree(document.body, ruleText);
      scanShadowRoots(document.body, ruleText);
    });
  }

  /**
   * Scan a specific subtree for all rules.
   */
  function scanSubtree(root) {
    if (!isEnabled || !root) return;

    blurRules.forEach((ruleText) => {
      blurTextInSubtree(root, ruleText);
      blurImagesInSubtree(root, ruleText);
      scanShadowRoots(root, ruleText);
    });
  }

  // ============================================================
  // UN-BLUR
  // ============================================================

  /**
   * Remove blur for a specific rule.
   */
  function unblurRule(ruleText) {
    const lowerRule = ruleText.toLowerCase();

    // --- Un-blur text spans ---
    const blurredSpans = document.querySelectorAll(
      `.${BLUR_TEXT_CLASS}[${DATA_ATTR}="${CSS.escape(lowerRule)}"]`
    );

    blurredSpans.forEach((span) => {
      const parent = span.parentNode;
      if (!parent) return;

      // Replace span with its text content
      const textNode = document.createTextNode(span.textContent);
      parent.replaceChild(textNode, span);

      // Merge adjacent text nodes
      parent.normalize();
    });

    // --- Un-blur images ---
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
   * Remove all blurs.
   */
  function clearAllBlurs() {
    // Un-blur text
    document.querySelectorAll(`.${BLUR_TEXT_CLASS}`).forEach((span) => {
      const parent = span.parentNode;
      if (!parent) return;
      const textNode = document.createTextNode(span.textContent);
      parent.replaceChild(textNode, span);
      parent.normalize();
    });

    // Un-blur images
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
      const imgMatches = document.querySelectorAll(`.${BLUR_IMG_CLASS}`).length;

      // Count images that have this specific rule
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

      // Debounce to batch rapid DOM changes
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        const addedNodes = new Set();

        mutations.forEach((mutation) => {
          // New nodes added
          mutation.addedNodes.forEach((node) => {
            if (node.nodeType === Node.ELEMENT_NODE && !node.classList?.contains(BLUR_TEXT_CLASS)) {
              addedNodes.add(node);
            }
          });

          // Character data changed
          if (mutation.type === "characterData" && mutation.target.parentElement) {
            addedNodes.add(mutation.target.parentElement);
          }
        });

        // Scan only new/changed nodes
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
    // popstate (back/forward)
    window.addEventListener("popstate", () => {
      handleNavigation();
    });

    // hashchange
    window.addEventListener("hashchange", () => {
      handleNavigation();
    });

    // URL polling — reliably catches ALL navigation in SPAs
    // pushState/replaceState intercepts don't work from content script
    // isolated world, so we poll instead
    urlPollInterval = setInterval(() => {
      if (location.href !== lastUrl) {
        lastUrl = location.href;
        handleNavigation();
      }
    }, 500);
  }

  /**
   * Handle a detected navigation event.
   * Clears old blurs and re-scans the new page content.
   */
  function handleNavigation() {
    lastUrl = location.href;

    // Wait for the new DOM content to render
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
        blurRules = (msg.rules || []).map((r) => r.toLowerCase());
        originalRules = msg.rules || [];
        isEnabled = msg.enabled !== false;

        if (isEnabled) {
          document.body.classList.remove(DISABLED_CLASS);
        } else {
          document.body.classList.add(DISABLED_CLASS);
        }

        // Apply deep blur state
        isDeepBlur = msg.deep === true;
        if (isDeepBlur) {
          document.body.classList.add(DEEP_CLASS);
        } else {
          document.body.classList.remove(DEEP_CLASS);
        }

        // Clear existing and re-scan
        clearAllBlurs();
        if (isEnabled && blurRules.length > 0) {
          fullScan();
        }

        sendResponse({ ok: true, counts: getMatchCounts() });
        break;
      }

      case "ADD_RULE": {
        const newRule = msg.text.toLowerCase();
        if (!blurRules.includes(newRule)) {
          blurRules.push(newRule);
          originalRules.push(msg.text);
        }

        if (isEnabled) {
          blurTextInSubtree(document.body, newRule);
          blurImagesInSubtree(document.body, newRule);
          scanShadowRoots(document.body, newRule);
        }

        // Update badge
        chrome.runtime.sendMessage({
          action: "UPDATE_BADGE",
          enabled: isEnabled,
          count: blurRules.length,
        }).catch(() => {});

        sendResponse({ ok: true, counts: getMatchCounts() });
        break;
      }

      case "REMOVE_RULE": {
        const removeRule = msg.text.toLowerCase();
        blurRules = blurRules.filter((r) => r !== removeRule);
        originalRules = originalRules.filter((r) => r.toLowerCase() !== removeRule);

        unblurRule(removeRule);

        chrome.runtime.sendMessage({
          action: "UPDATE_BADGE",
          enabled: isEnabled,
          count: blurRules.length,
        }).catch(() => {});

        sendResponse({ ok: true, counts: getMatchCounts() });
        break;
      }

      case "TOGGLE_BLUR": {
        if (typeof msg.enabled === "boolean") {
          isEnabled = msg.enabled;
        } else {
          isEnabled = !isEnabled;
        }

        if (isEnabled) {
          document.body.classList.remove(DISABLED_CLASS);
          fullScan();
        } else {
          document.body.classList.add(DISABLED_CLASS);
        }

        chrome.runtime.sendMessage({
          action: "UPDATE_BADGE",
          enabled: isEnabled,
          count: blurRules.length,
        }).catch(() => {});

        sendResponse({ ok: true, enabled: isEnabled });
        break;
      }

      case "CLEAR_ALL": {
        blurRules = [];
        originalRules = [];
        clearAllBlurs();

        chrome.runtime.sendMessage({
          action: "UPDATE_BADGE",
          enabled: isEnabled,
          count: 0,
        }).catch(() => {});

        sendResponse({ ok: true });
        break;
      }

      case "GET_STATS": {
        sendResponse({ counts: getMatchCounts() });
        break;
      }

      case "SET_DEEP_BLUR": {
        isDeepBlur = msg.deep === true;
        if (isDeepBlur) {
          document.body.classList.add(DEEP_CLASS);
        } else {
          document.body.classList.remove(DEEP_CLASS);
        }
        sendResponse({ ok: true, deep: isDeepBlur });
        break;
      }

      default:
        sendResponse({ ok: false, error: "Unknown action" });
    }

    return true; // Keep sendResponse channel open for async
  });

  // ============================================================
  // AUTO-INIT ON PAGE LOAD
  // ============================================================

  async function autoInit() {
    try {
      // Get current domain
      const domain = window.location.hostname;
      const key = `blurGuard_rules_${domain}`;

      const data = await chrome.storage.local.get([key, "blurGuard_globalEnabled", "blurGuard_persistRules", "blurGuard_deepBlur"]);

      const savedRules = data[key] || [];
      const globalEnabled = data.blurGuard_globalEnabled !== false; // default true
      const persist = data.blurGuard_persistRules !== false; // default true

      // Apply deep blur setting
      isDeepBlur = data.blurGuard_deepBlur === true;
      if (isDeepBlur) {
        document.body.classList.add(DEEP_CLASS);
      } else {
        document.body.classList.remove(DEEP_CLASS);
      }

      // If not persisting, don't load saved rules on fresh page load
      // But we still keep them for runtime (the popup will overwrite anyway)
      if (!persist) {
        // Clear saved rules on a fresh page load (session-only mode)
        // Check if this is a fresh load vs SPA navigation
        if (!sessionStorage.getItem("blurGuard_sessionActive")) {
          await chrome.storage.local.set({ [key]: [] });
          sessionStorage.setItem("blurGuard_sessionActive", "true");
          return;
        }
      }

      if (savedRules.length > 0 && globalEnabled) {
        blurRules = savedRules.map((r) => r.toLowerCase());
        originalRules = savedRules;
        isEnabled = true;
        fullScan();

        chrome.runtime.sendMessage({
          action: "UPDATE_BADGE",
          enabled: true,
          count: blurRules.length,
        }).catch(() => {});
      }
    } catch (err) {
      console.warn("[Blur Guard] Auto-init error:", err);
    }
  }

  // Listen for storage changes (sync across tabs)
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;

    const domain = window.location.hostname;
    const key = `blurGuard_rules_${domain}`;

    if (changes[key]) {
      const newRules = changes[key].newValue || [];
      blurRules = newRules.map((r) => r.toLowerCase());
      originalRules = newRules;
      clearAllBlurs();
      if (isEnabled) fullScan();
    }

    if (changes.blurGuard_globalEnabled) {
      isEnabled = changes.blurGuard_globalEnabled.newValue !== false;
      if (isEnabled) {
        document.body.classList.remove(DISABLED_CLASS);
        fullScan();
      } else {
        document.body.classList.add(DISABLED_CLASS);
      }
    }

    // Sync deep blur across tabs
    if (changes.blurGuard_deepBlur) {
      isDeepBlur = changes.blurGuard_deepBlur.newValue === true;
      if (isDeepBlur) {
        document.body.classList.add(DEEP_CLASS);
      } else {
        document.body.classList.remove(DEEP_CLASS);
      }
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
