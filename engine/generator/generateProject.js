import fs from "node:fs/promises";
import path from "node:path";
import { generateAssets } from "./generateAssets.js";
import {
  checkToolkitAvailable,
  runToolkitScript,
} from "../integration/framerToolkit.js";
import { safeSiteFolder } from "../security/urlValidator.js";

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Replace all original asset URLs (and HTML-escaped / query-variant forms) with local /assets/ paths.
 */
function rewriteAllAssetUrls(content, assetMap) {
  if (!content || !assetMap) return content;

  // Sort longest URLs first so query-string variants match before base URLs
  const entries = Object.entries(assetMap).sort(
    (a, b) => b[0].length - a[0].length
  );

  let updated = content;
  for (const [originalUrl, localPath] of entries) {
    if (!originalUrl || !localPath) continue;
    if (updated.includes(originalUrl)) {
      updated = updated.split(originalUrl).join(localPath);
    }
    const htmlEscaped = originalUrl.replace(/&/g, "&amp;");
    if (htmlEscaped !== originalUrl && updated.includes(htmlEscaped)) {
      updated = updated.split(htmlEscaped).join(localPath);
    }
  }

  // Fallback: match any remaining https://... URL whose base (without ?query) is in assetMap
  updated = updated.replace(/https?:\/\/[^\s"'`)>,]+/g, (rawUrl) => {
    const cleanUrl = rawUrl.replace(/&amp;/g, "&");
    if (assetMap[cleanUrl]) return assetMap[cleanUrl];
    const qIdx = cleanUrl.indexOf("?");
    if (qIdx !== -1) {
      const base = cleanUrl.slice(0, qIdx);
      if (assetMap[base]) return assetMap[base];
    }
    return rawUrl;
  });

  return updated;
}

/**
 * Sanitize JSX output from convert-page.mjs so Vite/Oxc compiles cleanly.
 */
function sanitizeConvertedJsx(jsxSource) {
  let out = jsxSource;

  // Remove Framer editor-bar iframes that fail CSP outside framer.com
  out = out.replace(
    /<iframe\b[^>]*framer\.com\/edit[^>]*>[\s\S]*?<\/iframe>/gi,
    ""
  );

  // Normalize SVG & XML attributes for React 19 JSX
  const svgAttrMap = [
    ["xmlns:xlink=", "xmlnsXlink="],
    ["xlink:href=", "xlinkHref="],
    ["xml:space=", "xmlSpace="],
    ["stroke-width=", "strokeWidth="],
    ["stroke-linecap=", "strokeLinecap="],
    ["stroke-linejoin=", "strokeLinejoin="],
    ["stroke-dasharray=", "strokeDasharray="],
    ["stroke-dashoffset=", "strokeDashoffset="],
    ["stroke-opacity=", "strokeOpacity="],
    ["stroke-miterlimit=", "strokeMiterlimit="],
    ["fill-rule=", "fillRule="],
    ["fill-opacity=", "fillOpacity="],
    ["clip-path=", "clipPath="],
    ["clip-rule=", "clipRule="],
    ["text-anchor=", "textAnchor="],
    ["font-family=", "fontFamily="],
    ["font-weight=", "fontWeight="],
    ["font-size=", "fontSize="],
    ["letter-spacing=", "letterSpacing="],
    ["stop-color=", "stopColor="],
    ["stop-opacity=", "stopOpacity="],
  ];
  for (const [from, to] of svgAttrMap) {
    out = out.replace(new RegExp(`\\b${from}`, "g"), to);
  }

  // Escape stray { or } in HTML text nodes (outside style={{...}})
  out = out.replace(/>([^<]*)</g, (match, text) => {
    if (!text.includes("{") && !text.includes("}")) return match;
    const safe = text.replace(/\{/g, "{'{'}").replace(/\}/g, "{'}'}");
    return `>${safe}<`;
  });

  // Ensure pre-hydration opacity:0.001 / opacity:0 inline states don't hide sections
  out = out.replace(/"opacity":"0\.00\d+"/g, '"opacity":"1"');

  // Load mirrored local assets eagerly so newly mounted responsive variants render below-the-fold images immediately
  out = out.replace(/\bloading="lazy"/g, 'loading="eager"');

  return out;
}

/**
 * Infer mobile & tablet max-width breakpoints from extracted CSS @media queries.
 */
function inferBreakpointsFromCss(cssText) {
  const maxWidths = [
    ...cssText.matchAll(/@media[^{]*max-width\s*:\s*([\d.]+)px/gi),
  ]
    .map((m) => Number(m[1]))
    .filter((n) => Number.isFinite(n) && n > 300);

  const mobileCandidates = maxWidths.filter((w) => w >= 400 && w <= 850);
  const tabletCandidates = maxWidths.filter((w) => w > 850 && w <= 1280);

  const mobileMax = mobileCandidates.length
    ? Math.max(...mobileCandidates)
    : 767.98;
  const tabletMax = tabletCandidates.length
    ? Math.max(...tabletCandidates)
    : 1024;

  return { mobileMax, tabletMax };
}

function buildTokensCss(analysis) {
  const palette = analysis?.designTokens?.tokenPalette || [
    { token: "--color-bg", hex: "#ffffff", role: "page-background" },
    { token: "--color-text", hex: "#111827", role: "body-text" },
  ];

  const lines = palette.map(
    (item) => `  ${item.token}: ${item.hex}; /* ${item.role} */`
  );

  const bodyFont =
    analysis?.designTokens?.typography?.bodyFontFamily || "sans-serif";

  return `/* Auto-generated design tokens from inspected website evidence */
:root {
${lines.join("\n")}
  --font-body: ${bodyFont};
}
`;
}

function buildResponsiveCss(analysis) {
  const mediaQueries = (analysis?.responsiveRules?.mediaQueries || [])
    .slice(0, 10)
    .map((mq) => `/* Detected breakpoint: @media ${mq} */`)
    .join("\n");

  return `/* Base normalization & responsive safeguards */
*,
*::before,
*::after {
  box-sizing: border-box;
}

html,
body {
  margin: 0;
  padding: 0;
  overflow-x: clip;
}

img,
svg,
video {
  max-width: 100%;
}

${mediaQueries}
`;
}

export async function generateProject({
  inspection,
  analysis,
  manifestPath,
  outputDir,
}) {
  if (!inspection || !inspection.url) {
    throw new Error("Inspection data is required to generate a project.");
  }

  const parsedUrl = new URL(inspection.url);
  const siteFolder = safeSiteFolder(parsedUrl.hostname);
  const workspaceDir = path.resolve(
    inspection.workspaceDir || path.join("workspace", siteFolder)
  );
  const resolvedOutputDir = path.resolve(
    outputDir || path.join(workspaceDir, "generated")
  );
  const resolvedManifestPath = path.resolve(
    manifestPath || path.join(workspaceDir, "assets", "manifest.json")
  );

  await fs.mkdir(resolvedOutputDir, { recursive: true });
  await fs.mkdir(path.join(resolvedOutputDir, "src", "components"), {
    recursive: true,
  });
  await fs.mkdir(path.join(resolvedOutputDir, "src", "styles"), {
    recursive: true,
  });
  await fs.mkdir(path.join(resolvedOutputDir, "src", "data"), {
    recursive: true,
  });

  // 1. Copy assets, generate asset-map.json and fonts.css (with unicode-range)
  const assetResult = await generateAssets(
    resolvedManifestPath,
    resolvedOutputDir
  );
  const assetMap = JSON.parse(
    await fs.readFile(assetResult.assetMapPath, "utf8")
  );

  // 2. Write design tokens CSS (:root)
  const tokensCss = buildTokensCss(analysis);
  const tokensCssPath = path.join(
    resolvedOutputDir,
    "src",
    "styles",
    "tokens.css"
  );
  await fs.writeFile(tokensCssPath, tokensCss, "utf8");

  // 3. Integrate lecturer's framer-to-next toolkit
  const toolkitInfo = await checkToolkitAvailable();
  const toolkitRuns = [];
  const sourceHtmlPath = path.resolve(
    inspection.sourceHtmlPath || path.join(workspaceDir, "source", "page.html")
  );

  let hasConvertedPage = false;
  let hasConvertedTablet = false;
  let hasConvertedMobile = false;

  if (toolkitInfo.available) {
    const relSourceHtml = path.relative(resolvedOutputDir, sourceHtmlPath);

    toolkitRuns.push(
      await runToolkitScript(
        "pretty-html",
        [relSourceHtml, "--out-dir", "_reference"],
        resolvedOutputDir
      )
    );

    const extractRun = await runToolkitScript(
      "extract-css",
      [relSourceHtml, "-o", "src/styles/extracted.css"],
      resolvedOutputDir
    );
    toolkitRuns.push(extractRun);

    const desktopHtmlPath = inspection.viewportHtmlPaths?.desktop
      ? path.resolve(inspection.viewportHtmlPaths.desktop)
      : sourceHtmlPath;
    const relDesktopHtml = path.relative(resolvedOutputDir, desktopHtmlPath);

    const convertRun = await runToolkitScript(
      "convert-page",
      [
        relDesktopHtml,
        "-o",
        "src/components/ConvertedPage.jsx",
        "--name",
        "ConvertedPage",
        "--server",
      ],
      resolvedOutputDir
    );
    toolkitRuns.push(convertRun);
    hasConvertedPage = convertRun.ok;

    if (inspection.viewportHtmlPaths?.tablet) {
      const relTabletHtml = path.relative(
        resolvedOutputDir,
        path.resolve(inspection.viewportHtmlPaths.tablet)
      );
      const tabletRun = await runToolkitScript(
        "convert-page",
        [
          relTabletHtml,
          "-o",
          "src/components/ConvertedTablet.jsx",
          "--name",
          "ConvertedTablet",
          "--server",
        ],
        resolvedOutputDir
      );
      toolkitRuns.push(tabletRun);
      hasConvertedTablet = tabletRun.ok;
    }

    if (inspection.viewportHtmlPaths?.mobile) {
      const relMobileHtml = path.relative(
        resolvedOutputDir,
        path.resolve(inspection.viewportHtmlPaths.mobile)
      );
      const mobileRun = await runToolkitScript(
        "convert-page",
        [
          relMobileHtml,
          "-o",
          "src/components/ConvertedMobile.jsx",
          "--name",
          "ConvertedMobile",
          "--server",
        ],
        resolvedOutputDir
      );
      toolkitRuns.push(mobileRun);
      hasConvertedMobile = mobileRun.ok;
    }

    toolkitRuns.push(
      await runToolkitScript(
        "audit-svgs",
        ["--assets", "public/assets", "-o", "_reference/svg-classification.json"],
        resolvedOutputDir
      )
    );

    if (extractRun.ok) {
      toolkitRuns.push(
        await runToolkitScript(
          "tokenize-css",
          ["--tokens", "src/styles/tokens.css", "src/styles/extracted.css"],
          resolvedOutputDir
        )
      );
    }
  }

  // 4. Use extracted.css (or fallback to inspection's combined CSS) and rewrite all asset URLs
  let siteCss = "";
  const extractedCssPath = path.join(
    resolvedOutputDir,
    "src",
    "styles",
    "extracted.css"
  );
  try {
    siteCss = await fs.readFile(extractedCssPath, "utf8");
  } catch {
    if (inspection.extractedCssPath) {
      try {
        siteCss = await fs.readFile(
          path.resolve(inspection.extractedCssPath),
          "utf8"
        );
      } catch {
        // Ignore if missing
      }
    }
  }

  siteCss = rewriteAllAssetUrls(siteCss, assetMap);
  await fs.writeFile(
    path.join(resolvedOutputDir, "src", "styles", "site.css"),
    siteCss,
    "utf8"
  );

  // 5. Post-process ConvertedPage.jsx (and tablet/mobile variants)
  const postProcessComponent = async (filePath) => {
    const rawJsx = await fs.readFile(filePath, "utf8");
    const rewrittenJsx = sanitizeConvertedJsx(
      rewriteAllAssetUrls(rawJsx, assetMap)
    );
    await fs.writeFile(filePath, rewrittenJsx, "utf8");
  };

  const convertedPagePath = path.join(
    resolvedOutputDir,
    "src",
    "components",
    "ConvertedPage.jsx"
  );
  if (hasConvertedPage) {
    await postProcessComponent(convertedPagePath);
  } else {
    const fallbackJsx = `import React from "react";

export default function ConvertedPage() {
  return (
    <main className="recreated-fallback">
      <header>
        <h1>${escapeHtml(inspection.title || parsedUrl.hostname)}</h1>
      </header>
      ${(inspection.sections || [])
        .map(
          (sec, idx) =>
            `<section key={${idx}} data-role="${escapeHtml(sec.tag)}">
        ${sec.headingText ? `<h2>${escapeHtml(sec.headingText)}</h2>` : ""}
        <p>${escapeHtml(sec.text || "")}</p>
      </section>`
        )
        .join("\n      ")}
    </main>
  );
}
`;
    await fs.writeFile(convertedPagePath, fallbackJsx, "utf8");
  }

  if (hasConvertedTablet) {
    await postProcessComponent(
      path.join(resolvedOutputDir, "src", "components", "ConvertedTablet.jsx")
    );
  }
  if (hasConvertedMobile) {
    await postProcessComponent(
      path.join(resolvedOutputDir, "src", "components", "ConvertedMobile.jsx")
    );
  }

  // 6. Write responsive.css, App.jsx, main.jsx, index.html, package.json, vite.config.js, data, README.md
  await fs.writeFile(
    path.join(resolvedOutputDir, "src", "styles", "responsive.css"),
    buildResponsiveCss(analysis),
    "utf8"
  );

  const faviconLocal = inspection.metadata?.favicon
    ? assetMap[inspection.metadata.favicon] || ""
    : "";

  const indexHtml = `<!doctype html>
<html lang="${escapeHtml(inspection.metadata?.language || "en")}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="${escapeHtml(
      inspection.metadata?.viewport || "width=device-width, initial-scale=1.0"
    )}" />
    <title>${escapeHtml(inspection.title || parsedUrl.hostname)}</title>
    ${
      inspection.metadata?.description
        ? `<meta name="description" content="${escapeHtml(
            inspection.metadata.description
          )}" />`
        : ""
    }
    ${
      faviconLocal
        ? `<link rel="icon" href="${escapeHtml(faviconLocal)}" />`
        : ""
    }
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.jsx"></script>
  </body>
</html>
`;
  await fs.writeFile(
    path.join(resolvedOutputDir, "index.html"),
    indexHtml,
    "utf8"
  );

  const { mobileMax, tabletMax } = inferBreakpointsFromCss(siteCss);

  const appJsx = `import React, { useEffect, useState } from "react";
import ConvertedPage from "./components/ConvertedPage.jsx";
${hasConvertedTablet ? 'import ConvertedTablet from "./components/ConvertedTablet.jsx";\n' : ""}${hasConvertedMobile ? 'import ConvertedMobile from "./components/ConvertedMobile.jsx";\n' : ""}
function getViewportMode() {
  if (typeof window === "undefined") return "desktop";
  if (window.innerWidth <= ${mobileMax}) return "mobile";
  if (window.innerWidth <= ${tabletMax}) return "tablet";
  return "desktop";
}

export default function App() {
  const [mode, setMode] = useState(getViewportMode);

  useEffect(() => {
    const onResize = () => setMode(getViewportMode());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    const onClick = (event) => {
      const anchor = event.target.closest('a[href^="#"]');
      if (anchor) {
        const id = anchor.getAttribute("href")?.slice(1);
        const target = id ? document.getElementById(id) : null;
        if (target) {
          event.preventDefault();
          target.scrollIntoView({ behavior: "smooth" });
        }
      }
      const toggle = event.target.closest("[aria-expanded]");
      if (toggle) {
        const expanded = toggle.getAttribute("aria-expanded") === "true";
        toggle.setAttribute("aria-expanded", String(!expanded));
      }
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

${hasConvertedMobile ? '  if (mode === "mobile") return <ConvertedMobile />;\n' : ""}${hasConvertedTablet ? '  if (mode === "tablet") return <ConvertedTablet />;\n' : ""}  return <ConvertedPage />;
}
`;
  await fs.writeFile(
    path.join(resolvedOutputDir, "src", "App.jsx"),
    appJsx,
    "utf8"
  );

  const mainJsx = `import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/fonts.css";
import "./styles/site.css";
import "./styles/responsive.css";
import App from "./App.jsx";

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <App />
  </StrictMode>
);
`;
  await fs.writeFile(
    path.join(resolvedOutputDir, "src", "main.jsx"),
    mainJsx,
    "utf8"
  );

  const pkgJson = {
    name: `recreated-${siteFolder.replace(/[^a-z0-9-]/g, "-")}`,
    private: true,
    version: "1.0.0",
    type: "module",
    scripts: {
      dev: "vite",
      build: "vite build",
      preview: "vite preview",
    },
    dependencies: {
      react: "^19.0.0",
      "react-dom": "^19.0.0",
    },
    devDependencies: {
      "@vitejs/plugin-react": "^4.3.4",
      vite: "^6.0.0",
    },
  };
  await fs.writeFile(
    path.join(resolvedOutputDir, "package.json"),
    JSON.stringify(pkgJson, null, 2),
    "utf8"
  );

  const viteConfig = `import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
});
`;
  await fs.writeFile(
    path.join(resolvedOutputDir, "vite.config.js"),
    viteConfig,
    "utf8"
  );

  await fs.writeFile(
    path.join(resolvedOutputDir, "src", "data", "siteMetadata.json"),
    JSON.stringify(
      {
        sourceUrl: inspection.url,
        title: inspection.title,
        metadata: inspection.metadata,
        generatedAt: new Date().toISOString(),
      },
      null,
      2
    ),
    "utf8"
  );

  if (analysis) {
    await fs.writeFile(
      path.join(resolvedOutputDir, "src", "data", "analysisSummary.json"),
      JSON.stringify(analysis, null, 2),
      "utf8"
    );
  }

  const readme = `# Recreated Website: ${inspection.title || parsedUrl.hostname}

Generated locally from \`${inspection.url}\`.

## Setup & Run

\`\`\`bash
npm install
npm run dev
\`\`\`

To build for production:

\`\`\`bash
npm run build
npm run preview
\`\`\`

## Structure

- \`public/assets/\`: Local copies of all discovered images, SVGs, fonts, and videos.
- \`src/styles/tokens.css\`: Extracted CSS custom properties (\`:root\`).
- \`src/styles/fonts.css\`: Local \`@font-face\` rules with weights, styles, display, and \`unicode-range\`.
- \`src/styles/site.css\`: Extracted & tokenized page styles with local asset URLs.
- \`src/components/ConvertedPage.jsx\`: Recreated React component tree (powered by \`framer-to-next\` conversion + local asset rewriting).
- \`asset-map.json\`: Mapping from original URLs to local \`/assets/\` paths.
`;
  await fs.writeFile(
    path.join(resolvedOutputDir, "README.md"),
    readme,
    "utf8"
  );

  return {
    siteFolder,
    outputDir: resolvedOutputDir,
    relativeOutputDir: path.relative(process.cwd(), resolvedOutputDir),
    assetsCopied: assetResult.copied,
    assetsFailed: assetResult.failed,
    fontsDeclared: assetResult.fonts,
    toolkitUsed: toolkitInfo.available,
    toolkitRuns,
    filesGenerated: [
      "package.json",
      "vite.config.js",
      "index.html",
      "README.md",
      "asset-map.json",
      "public/assets/*",
      "src/main.jsx",
      "src/App.jsx",
      "src/components/ConvertedPage.jsx",
      "src/styles/tokens.css",
      "src/styles/fonts.css",
      "src/styles/site.css",
      "src/styles/responsive.css",
      "src/data/siteMetadata.json",
    ],
  };
}
