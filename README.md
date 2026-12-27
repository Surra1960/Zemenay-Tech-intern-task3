# Livery-Inspired Website Recreation Tool

A local-first website inspection, asset mirroring, analysis, React project generation, and visual comparison tool built on Node.js, Express, Playwright, and React, extending the lecturer's `framer-to-next` toolkit.

## What It Does

1. **Browser Inspection (`Playwright`)**: Opens a target URL in headless Chromium across desktop (`1440×900`), tablet (`768×1024`), and mobile (`390×844`) viewports, scrolls to trigger lazy-loaded content, extracts DOM structure, computed styles, metadata, `srcset`/`<picture>` images, `::before`/`::after` pseudo-element backgrounds, cross-origin stylesheets, `@font-face` rules (including `unicode-range`), and captures full-page screenshots.
2. **Website Analysis**: Transforms inspection data into semantic sections, component candidates, `:root` color tokens, typography scale, spacing/radius tokens, layout patterns, responsive rules, and interactive element summaries.
3. **Asset Management**: Downloads discovered images, SVGs, fonts, videos, posters, and favicons concurrently with SSRF protection, size limits (20 MB), caching, and generates `manifest.json`, `asset-map.json`, and `src/styles/fonts.css`.
4. **React Project Generation**: Integrates the lecturer's `framer-to-next` scripts (`pretty-html`, `extract-css`, `convert-page`, `audit-svgs`, `tokenize-css`) without modifying the original toolkit, rewrites all asset URLs to local `/assets/` paths, infers CSS breakpoints for responsive DOM switching, and emits a standalone runnable Vite + React project.
5. **Local Preview & Visual Comparison**: Installs dependencies and starts a local preview server for the generated project, captures matching desktop/tablet/mobile screenshots, checks runtime console/page/network/image health, and computes pixel diffs (`pixelmatch`) with side-by-side, opacity overlay, and pixel-diff views in the UI.

## Architecture

- `engine/security/urlValidator.js` — URL validation, private/loopback/link-local IP blocking (SSRF protection), safe redirect handling, and hostname sanitization.
- `engine/browser/inspectWebsite.js` — Multi-viewport Playwright inspection, lazy-load scrolling, cross-origin stylesheet fetching, and original screenshot capture.
- `engine/analysis/analyzeWebsite.js` — Design token, section, component, layout, and responsive analysis (`analysis.json`).
- `engine/assets/downloadAssets.js` — Concurrent, SSRF-safe asset downloader with caching and `manifest.json`.
- `engine/integration/framerToolkit.js` — Non-destructive runner invoking `../framer-to-next/framer-to-next/scripts/*.mjs`.
- `engine/generator/generateAssets.js` — Copies downloaded assets into `public/assets/`, builds `asset-map.json` and `src/styles/fonts.css`.
- `engine/generator/generateProject.js` — Orchestrates `framer-to-next`, rewrites asset URLs, sanitizes JSX, infers breakpoints, and writes the standalone Vite + React project.
- `engine/runner/projectRunner.js` — Installs dependencies and manages local Vite preview processes (`taskkill` tree cleanup on Windows).
- `engine/compare/compareVisuals.js` — Captures generated screenshots, checks runtime health, and computes `pixelmatch` diffs (`comparison.json`).
- `server/index.js` & `server/routes/workflowRoutes.js` — Local-first Express API bound to `127.0.0.1:3000`.
- `src/App.jsx` & `src/components/VisualComparison.jsx` — React studio UI for running the workflow step-by-step or end-to-end.

## Integration with `framer-to-next`

The lecturer's toolkit at `../framer-to-next/framer-to-next` is invoked as an external CLI tool inside each generated project directory and is **never modified**:

- `pretty-html.mjs` → `_reference/page-source.html`
- `extract-css.mjs` → `src/styles/extracted.css`
- `convert-page.mjs` → `src/components/ConvertedPage.jsx`, `ConvertedTablet.jsx`, `ConvertedMobile.jsx`
- `audit-svgs.mjs` → `_reference/svg-classification.json`
- `tokenize-css.mjs` → replaces matching brand hex values in `extracted.css` with `:root` variables from `src/styles/tokens.css`

## Prerequisites

- **Node.js** `>= 18.17` (tested on Node 20+/26 on Windows)
- **npm**
- **Playwright Chromium** (`npx playwright install chromium`)

## Installation

```powershell
npm install
npx playwright install chromium
```

## Running the Tool

Start the backend and frontend in two terminals:

```powershell
# Terminal 1: Express backend (http://127.0.0.1:3000)
npm run server

# Terminal 2: Vite frontend (http://localhost:5173)
npm run dev
```

Open `http://localhost:5173` in your browser, enter a public HTTP/HTTPS URL (e.g., `https://globaltize.com`), and either click **Recreate Website** or step through **1. Inspect → 2. Analyze → 3. Download Assets → 4. Generate React App → 5. Launch Preview → 6. Visual Compare**.

## Where Generated Projects Are Stored

All per-site artifacts are written under `workspace/<hostname>/` (excluded from Git via `.gitignore`):

- `workspace/<hostname>/source/` — Captured HTML (`page.html`, `page-desktop.html`, `page-tablet.html`, `page-mobile.html`) and CSS
- `workspace/<hostname>/assets/` — Downloaded assets and `manifest.json`
- `workspace/<hostname>/screenshots/` — `original-*.png`, `generated-*.png`, and `diff-*.png`
- `workspace/<hostname>/generated/` — Standalone Vite + React project (runs independently via `npm install && npm run dev`)

## Testing Commands

```powershell
npm run lint
npm run build
node tests/verify-e2e.mjs
node tests/verify-widths.mjs
node tests/verify-ui.mjs
```

## Known Limitations

- **Runtime JavaScript behavior**: Custom client-side scripts (e.g. scroll-triggered animations, carousels, dynamic tab/form state) from the inspected site are not re-implemented beyond CSS transitions, smooth `#anchor` scrolling, and `aria-expanded` attribute toggling.
- **Full-page component output**: `convert-page.mjs` generates full-page viewport components (`ConvertedPage.jsx`, `ConvertedTablet.jsx`, `ConvertedMobile.jsx`) rather than automatically splitting every section into separate files.
- **Discrete viewport DOM snapshots**: Responsive DOM switching uses the 3 inspected viewport snapshots aligned to CSS `@media` breakpoints rather than re-hydrating arbitrary DOM mutations at every pixel width.
