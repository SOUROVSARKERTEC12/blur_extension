# 🔒 Blur Guard — Chrome Extension

> Shield your eyes from unwanted content. Blur sensitive text and images on any webpage.

## Features

- ✅ **Text Blurring** — Input any keyword; all matching text on the page is instantly blurred
- ✅ **Image Blurring** — Images with matching `title`, `alt`, `aria-label`, or filename are blurred
- ✅ **Hover to Reveal** — Hold hover for 2 seconds to temporarily reveal blurred content
- ✅ **Dynamic Content Support** — Automatically blurs new content loaded via infinite scroll, AJAX, or SPA navigation
- ✅ **Per-Domain Rules** — Rules are scoped to each website independently
- ✅ **Persist Toggle** — Choose whether rules persist across browser sessions or are session-only
- ✅ **Keyboard Shortcut** — Press `Alt + B` to quickly toggle blur on/off
- ✅ **Cross-Tab Sync** — Rules update instantly across all tabs of the same site
- ✅ **Shadow DOM Support** — Scans inside open Web Components
- ✅ **iFrame Support** — Works inside same-origin iframes

## Installation

1. Open Chrome and navigate to `chrome://extensions/`
2. Enable **Developer mode** (toggle in the top-right)
3. Click **Load unpacked**
4. Select the `blur_extension` folder
5. The Blur Guard icon will appear in your extensions toolbar

## Usage

1. Click the **Blur Guard** icon in the toolbar
2. Type a keyword in the input field
3. Click **+** or press **Enter**
4. All matching text and images on the current page will be blurred
5. Hover over blurred content for 2 seconds to reveal it temporarily
6. Remove individual rules with the **✕** button, or use **Clear All**

## File Structure

```
blur_extension/
├── manifest.json     # Extension config (Manifest V3)
├── popup.html        # Popup UI
├── popup.css         # Popup styles
├── popup.js          # Popup logic
├── content.js        # Core blur engine
├── blur.css          # Injected blur styles
├── background.js     # Service worker
├── icons/            # Extension icons
└── README.md
```

## Keyboard Shortcuts

| Shortcut   | Action           |
|------------|------------------|
| `Alt + B`  | Toggle blur on/off |
| `Enter`    | Add rule (when popup is open) |
