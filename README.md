# Blur Guard - Chrome Extension

Shield your eyes from unwanted content. Blur sensitive text and images on webpages.

## Features

- Text blurring: add keyword rules and blur matching text instantly.
- Image blurring: blur images/media matching alt/title/aria-label or filename.
- Hover reveal: hold hover for 2 seconds to reveal temporarily.
- Dynamic content support: handles infinite scroll, AJAX, and SPA updates.
- Per-domain rules: each site keeps separate rules.
- Session or persistent mode: keep rules across restarts or clear on browser restart.
- Keyboard shortcut: `Alt + B` toggles blur on/off.
- Cross-tab sync: updates apply across tabs for the same domain.
- Shadow DOM and iframe support (same-origin access only).

## Installation

1. Open `chrome://extensions/`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select the `blur_extension` folder.

## Usage

1. Open the extension popup.
2. Type text to blur.
3. Click `+` or press `Enter`.
4. Remove individual rules with the `x` button or use **Clear All**.

## File Structure

```text
blur_extension/
|- manifest.json
|- popup.html
|- popup.css
|- popup.js
|- content.js
|- blur.css
|- background.js
|- icons/
`- README.md
```

## Keyboard Shortcuts

- `Alt + B`: Toggle blur on/off.
- `Enter`: Add rule while popup input is focused.
