import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import {
  validatePublicUrl,
  fetchWithSafeRedirects,
  safeSiteFolder,
} from "../security/urlValidator.js";

export const VIEWPORTS = [
  { device: "desktop", width: 1440, height: 900 },
  { device: "tablet", width: 768, height: 1024 },
  { device: "mobile", width: 390, height: 844 },
];

/**
 * Scroll down the page in steps to trigger lazy-loaded images, videos, and sections.
 */
async function scrollForLazyContent(page) {
  const totalHeight = await page.evaluate(
    () => document.documentElement.scrollHeight
  );
  const step = 650;
  for (let y = 0; y <= totalHeight; y += step) {
    await page.evaluate((pos) => window.scrollTo(0, pos), y);
    await page.waitForTimeout(180);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(400);
}

/**
 * Parse @font-face blocks from raw CSS text (used as fallback for cross-origin stylesheets).
 */
function parseFontFaceFromCssText(cssText, baseUrl) {
  const results = [];
  const blockRe = /@font-face\s*\{([^}]*)\}/gi;
  let match;

  while ((match = blockRe.exec(cssText)) !== null) {
    const body = match[1];
    const getProp = (name) => {
      const m = body.match(new RegExp(`${name}\\s*:\\s*([^;]+)`, "i"));
      return m ? m[1].trim() : "";
    };

    const family = getProp("font-family").replace(/["']/g, "").trim();
    const src = getProp("src");
    const weight = getProp("font-weight") || "normal";
    const style = getProp("font-style") || "normal";
    const display = getProp("font-display") || "swap";
    const unicodeRange = getProp("unicode-range") || "";

    if (!src) continue;
    const urlMatches = [...src.matchAll(/url\(["']?(.*?)["']?\)/g)];
    for (const um of urlMatches) {
      const raw = um[1].trim();
      if (!raw || raw.startsWith("data:")) continue;
      try {
        const resolved = new URL(raw, baseUrl).href;
        results.push({
          family,
          url: resolved,
          weight,
          style,
          display,
          unicodeRange,
        });
      } catch {
        // Ignore malformed URLs inside @font-face src
      }
    }
  }

  return results;
}

/**
 * Parse :hover / :focus / @media rules from raw CSS text for analysis.
 */
function parseCssMetadata(cssText) {
  const hoverRules = [];
  const mediaQueries = new Set();

  const mediaRe = /@media\s*([^{]+)\{/gi;
  let m;
  while ((m = mediaRe.exec(cssText)) !== null) {
    mediaQueries.add(m[1].trim());
  }

  const hoverRe = /([^{}]+:(?:hover|focus|focus-visible)[^{}]*)\{([^}]*)\}/gi;
  let h;
  while ((h = hoverRe.exec(cssText)) !== null && hoverRules.length < 150) {
    hoverRules.push({
      selector: h[1].trim(),
      declarations: h[2].trim().slice(0, 300),
    });
  }

  return {
    hoverRules,
    mediaQueries: [...mediaQueries],
  };
}

export async function inspectWebsite(targetUrl, options = {}) {
  const { captureScreenshots = true } = options;
  const validatedUrl = await validatePublicUrl(targetUrl);

  const browser = await chromium.launch({ headless: true });

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
    });

    // Block navigation/subrequests to private networks inside Chromium.
    await context.route("**/*", async (route) => {
      const reqUrl = route.request().url();
      if (
        reqUrl.startsWith("data:") ||
        reqUrl.startsWith("blob:") ||
        reqUrl.startsWith("about:")
      ) {
        return route.continue();
      }
      try {
        await validatePublicUrl(reqUrl);
        return route.continue();
      } catch {
        return route.abort();
      }
    });

    const page = await context.newPage();

    await page.goto(validatedUrl.href, {
      waitUntil: "domcontentloaded",
      timeout: 60000,
    });

    await page.waitForLoadState("networkidle", { timeout: 15000 }).catch(() => {});
    await scrollForLazyContent(page);
    await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(800);

    const finalUrl = page.url();
    const finalParsedUrl = await validatePublicUrl(finalUrl);
    const siteFolder = safeSiteFolder(finalParsedUrl.hostname);
    const siteWorkspace = path.resolve("workspace", siteFolder);
    const sourceDir = path.join(siteWorkspace, "source");
    const screenshotsDir = path.join(siteWorkspace, "screenshots");

    await fs.mkdir(sourceDir, { recursive: true });
    await fs.mkdir(screenshotsDir, { recursive: true });

    const inspectLayout = () =>
      page.evaluate(() => {
        const clean = (value) => value?.trim() || "";

        const getStyles = (element) => {
          const style = getComputedStyle(element);
          return {
            display: style.display,
            position: style.position,
            flexDirection: style.flexDirection,
            justifyContent: style.justifyContent,
            alignItems: style.alignItems,
            gridTemplateColumns: style.gridTemplateColumns,
            gap: style.gap,
            width: style.width,
            height: style.height,
            maxWidth: style.maxWidth,
            backgroundColor: style.backgroundColor,
            backgroundImage: style.backgroundImage,
            color: style.color,
            fontFamily: style.fontFamily,
            fontSize: style.fontSize,
            fontWeight: style.fontWeight,
            lineHeight: style.lineHeight,
            letterSpacing: style.letterSpacing,
            padding: style.padding,
            margin: style.margin,
            borderRadius: style.borderRadius,
            boxShadow: style.boxShadow,
            border: style.border,
          };
        };

        const getBounds = (element) => {
          const rect = element.getBoundingClientRect();
          return {
            x: Math.round(rect.x + window.scrollX),
            y: Math.round(rect.y + window.scrollY),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          };
        };

        const headings = [
          ...document.querySelectorAll("h1, h2, h3, h4, h5, h6"),
        ]
          .map((element) => ({
            tag: element.tagName.toLowerCase(),
            text: clean(element.innerText),
            className:
              typeof element.className === "string" ? element.className : "",
            bounds: getBounds(element),
            styles: getStyles(element),
          }))
          .filter((item) => item.text);

        const paragraphs = [...document.querySelectorAll("p")]
          .map((element) => ({
            text: clean(element.innerText),
            bounds: getBounds(element),
            styles: getStyles(element),
          }))
          .filter((item) => item.text)
          .slice(0, 120);

        const buttons = [
          ...document.querySelectorAll(
            'button, [role="button"], a[class*="btn"], a[class*="button"]'
          ),
        ]
          .map((element) => ({
            tag: element.tagName.toLowerCase(),
            text: clean(element.innerText),
            href: element.getAttribute("href") || "",
            ariaLabel: element.getAttribute("aria-label") || "",
            bounds: getBounds(element),
            styles: getStyles(element),
          }))
          .filter((item) => item.text || item.ariaLabel);

        const navItems = [...document.querySelectorAll("nav a, header a")]
          .map((element) => ({
            text: clean(element.innerText),
            href: element.href || element.getAttribute("href") || "",
            bounds: getBounds(element),
          }))
          .filter((item) => item.text);

        const forms = [...document.querySelectorAll("form")].map((form) => ({
          action: form.getAttribute("action") || "",
          method: (form.getAttribute("method") || "get").toLowerCase(),
          inputs: [...form.querySelectorAll("input, textarea, select")].map(
            (input) => ({
              tag: input.tagName.toLowerCase(),
              type: input.getAttribute("type") || "text",
              name: input.getAttribute("name") || "",
              placeholder: input.getAttribute("placeholder") || "",
              required: input.hasAttribute("required"),
            })
          ),
        }));

        let sectionNodes = [
          ...document.querySelectorAll(
            "main, section, header, footer, nav, aside, article"
          ),
        ];

        // Fallback for div-only pages (e.g. some Framer or SPA sites)
        if (sectionNodes.length < 3) {
          const candidates = [
            ...document.querySelectorAll("body > div > div, [data-framer-name]"),
          ].filter((el) => {
            const r = el.getBoundingClientRect();
            return r.height >= 80 && r.width >= 200;
          });
          sectionNodes = [...new Set([...sectionNodes, ...candidates])].slice(
            0,
            60
          );
        }

        const sections = sectionNodes.map((element, index) => ({
          index,
          tag: element.tagName.toLowerCase(),
          id: element.id || "",
          framerName: element.getAttribute("data-framer-name") || "",
          ariaLabel: element.getAttribute("aria-label") || "",
          className:
            typeof element.className === "string" ? element.className : "",
          text: clean(element.innerText).slice(0, 500),
          styles: getStyles(element),
          bounds: getBounds(element),
          imageCount: element.querySelectorAll("img").length,
          headingText: clean(
            element.querySelector("h1, h2, h3")?.innerText || ""
          ),
        }));

        return {
          viewport: {
            width: window.innerWidth,
            height: window.innerHeight,
          },
          document: {
            width: document.documentElement.scrollWidth,
            height: document.documentElement.scrollHeight,
          },
          horizontalOverflow:
            document.documentElement.scrollWidth > window.innerWidth,
          backgroundColor: getComputedStyle(document.body).backgroundColor,
          color: getComputedStyle(document.body).color,
          fontFamily: getComputedStyle(document.body).fontFamily,
          headings,
          paragraphs,
          buttons,
          navItems,
          forms,
          sections,
        };
      });

    const desktop = await inspectLayout();

    const metadata = await page.evaluate(() => ({
      description:
        document.querySelector('meta[name="description"]')?.content || "",
      keywords: document.querySelector('meta[name="keywords"]')?.content || "",
      viewport: document.querySelector('meta[name="viewport"]')?.content || "",
      language: document.documentElement.lang || "",
      favicon: document.querySelector('link[rel~="icon"]')?.href || "",
      ogTitle:
        document.querySelector('meta[property="og:title"]')?.content || "",
      ogDescription:
        document.querySelector('meta[property="og:description"]')?.content ||
        "",
      ogImage:
        document.querySelector('meta[property="og:image"]')?.content || "",
      canonical: document.querySelector('link[rel="canonical"]')?.href || "",
    }));

    // Discover <img>, srcset, and <picture><source> images
    const images = await page.evaluate(() => {
      const parseSrcset = (srcsetValue) => {
        if (!srcsetValue) return [];
        return srcsetValue
          .split(",")
          .map((part) => part.trim().split(/\s+/)[0])
          .filter(Boolean)
          .map((u) => {
            try {
              return new URL(u, document.baseURI).href;
            } catch {
              return null;
            }
          })
          .filter(Boolean);
      };

      const items = [];
      const seen = new Set();

      for (const image of document.images) {
        const primary = image.currentSrc || image.src;
        const srcsetUrls = parseSrcset(image.getAttribute("srcset"));
        const rect = image.getBoundingClientRect();

        if (primary && !seen.has(primary)) {
          seen.add(primary);
          items.push({
            src: primary,
            alt: image.alt || "",
            width: image.naturalWidth,
            height: image.naturalHeight,
            renderedWidth: Math.round(rect.width),
            renderedHeight: Math.round(rect.height),
            loading: image.loading || "auto",
            srcsetUrls,
          });
        }

        for (const candidate of srcsetUrls) {
          if (!seen.has(candidate)) {
            seen.add(candidate);
            items.push({
              src: candidate,
              alt: image.alt || "",
              width: image.naturalWidth,
              height: image.naturalHeight,
              renderedWidth: Math.round(rect.width),
              renderedHeight: Math.round(rect.height),
              loading: image.loading || "auto",
              fromSrcset: true,
            });
          }
        }
      }

      for (const source of document.querySelectorAll("picture source[srcset]")) {
        for (const candidate of parseSrcset(source.getAttribute("srcset"))) {
          if (!seen.has(candidate)) {
            seen.add(candidate);
            items.push({
              src: candidate,
              alt: "",
              width: 0,
              height: 0,
              loading: "auto",
              fromSrcset: true,
            });
          }
        }
      }

      return items;
    });

    const inlineSvgs = await page.evaluate(() =>
      [...document.querySelectorAll("svg")]
        .map((svg) => {
          const rect = svg.getBoundingClientRect();
          return {
            width: Math.round(rect.width),
            height: Math.round(rect.height),
            viewBox: svg.getAttribute("viewBox") || "",
            hasUse: Boolean(svg.querySelector("use")),
            className:
              typeof svg.className?.baseVal === "string"
                ? svg.className.baseVal
                : "",
          };
        })
        .slice(0, 120)
    );

    const links = await page.evaluate(() =>
      [...document.querySelectorAll("a[href]")].map((link) => ({
        text: link.innerText.trim(),
        href: link.href,
        target: link.target || "_self",
        title: link.title || "",
      }))
    );

    const resources = await page.evaluate(() => {
      const backgroundImages = [];
      const videos = [];
      const fonts = [];
      const seenBackgrounds = new Set();
      const seenFonts = new Set();

      const extractUrls = (value) => {
        if (!value || value === "none") return [];
        const matches = [...value.matchAll(/url\(["']?(.*?)["']?\)/g)];
        return matches
          .map((match) => {
            const raw = match[1]?.trim();
            if (!raw || raw.startsWith("data:")) return null;
            try {
              return new URL(raw, document.baseURI).href;
            } catch {
              return null;
            }
          })
          .filter(Boolean);
      };

      // Find CSS background images on elements AND ::before / ::after pseudo-elements.
      for (const element of document.querySelectorAll("*")) {
        for (const pseudo of [null, "::before", "::after"]) {
          const style = getComputedStyle(element, pseudo);
          for (const imageUrl of extractUrls(style.backgroundImage)) {
            if (!seenBackgrounds.has(imageUrl)) {
              seenBackgrounds.add(imageUrl);
              backgroundImages.push({
                url: imageUrl,
                element: element.tagName.toLowerCase(),
                pseudo: pseudo || "",
                className:
                  typeof element.className === "string"
                    ? element.className
                    : "",
                id: element.id || "",
              });
            }
          }
        }
      }

      // Find video files and poster images.
      for (const video of document.querySelectorAll("video")) {
        if (video.poster) {
          videos.push({ type: "poster", url: video.poster });
        }
        for (const source of video.querySelectorAll("source")) {
          if (source.src) {
            videos.push({
              type: "video",
              url: source.src,
              mimeType: source.type || "",
            });
          }
        }
        if (video.src) {
          videos.push({
            type: "video",
            url: video.src,
            mimeType: video.getAttribute("type") || "",
          });
        }
      }

      // Read @font-face rules where browser security permits.
      const accessibleCssBlocks = [];
      const blockedStylesheetHrefs = [];

      const inspectRules = (rules) => {
        for (const rule of rules) {
          if (rule.type === CSSRule.FONT_FACE_RULE) {
            const family = rule.style
              .getPropertyValue("font-family")
              .replace(/["']/g, "")
              .trim();
            const unicodeRange = rule.style
              .getPropertyValue("unicode-range")
              .trim();

            for (const fontUrl of extractUrls(
              rule.style.getPropertyValue("src")
            )) {
              const key = `${family}|${fontUrl}|${unicodeRange}`;
              if (!seenFonts.has(key)) {
                seenFonts.add(key);
                fonts.push({
                  family,
                  url: fontUrl,
                  weight:
                    rule.style.getPropertyValue("font-weight").trim() ||
                    "normal",
                  style:
                    rule.style.getPropertyValue("font-style").trim() ||
                    "normal",
                  display:
                    rule.style.getPropertyValue("font-display").trim() ||
                    "swap",
                  unicodeRange,
                });
              }
            }
          }

          if (rule.cssRules) {
            inspectRules(rule.cssRules);
          }
        }
      };

      for (const sheet of document.styleSheets) {
        try {
          inspectRules(sheet.cssRules);
          if (!sheet.href) {
            accessibleCssBlocks.push(
              [...sheet.cssRules].map((r) => r.cssText).join("\n")
            );
          }
        } catch {
          if (sheet.href) {
            blockedStylesheetHrefs.push(sheet.href);
          }
        }
      }

      return {
        backgroundImages,
        videos,
        fontFiles: fonts,
        blockedStylesheetHrefs,
        inlineCssText: accessibleCssBlocks.join("\n"),
      };
    });

    // Fetch cross-origin or blocked stylesheets in Node (with SSRF validation)
    const externalCssParts = [];
    const seenFontKeys = new Set(
      resources.fontFiles.map(
        (f) => `${f.family}|${f.url}|${f.unicodeRange || ""}`
      )
    );

    const stylesheetUrls = await page.evaluate(() =>
      [...document.querySelectorAll('link[rel="stylesheet"][href]')].map(
        (el) => el.href
      )
    );

    const allExternalSheetUrls = [
      ...new Set([...stylesheetUrls, ...resources.blockedStylesheetHrefs]),
    ];

    for (const sheetUrl of allExternalSheetUrls) {
      try {
        const { response } = await fetchWithSafeRedirects(sheetUrl, {
          timeoutMs: 15000,
        });
        if (!response.ok) continue;
        const cssText = await response.text();
        if (cssText.length > 5 * 1024 * 1024) continue;
        externalCssParts.push(`/* Source: ${sheetUrl} */\n${cssText}`);

        for (const font of parseFontFaceFromCssText(cssText, sheetUrl)) {
          const key = `${font.family}|${font.url}|${font.unicodeRange || ""}`;
          if (!seenFontKeys.has(key)) {
            seenFontKeys.add(key);
            resources.fontFiles.push(font);
          }
        }
      } catch {
        // Skip unreachable or blocked external stylesheets gracefully
      }
    }

    const combinedCssText = [
      resources.inlineCssText || "",
      ...externalCssParts,
    ]
      .filter(Boolean)
      .join("\n\n");

    const cssMetadata = parseCssMetadata(combinedCssText);

    // Save raw page HTML and combined CSS for framer-to-next & generator
    const renderedHtml = await page.content();
    const pageHtmlPath = path.join(sourceDir, "page.html");
    const extractedCssPath = path.join(sourceDir, "styles.css");
    await fs.writeFile(pageHtmlPath, renderedHtml, "utf8");
    await fs.writeFile(extractedCssPath, combinedCssText, "utf8");

    const fonts = await page.evaluate(() => {
      const families = [
        ...new Set([
          ...[...document.fonts].map((font) => font.family),
          ...[
            document.body,
            ...document.querySelectorAll("h1, h2, h3, p, button"),
          ].map((element) => getComputedStyle(element).fontFamily),
        ]),
      ].filter(Boolean);

      return families.map((family) => ({
        family,
        loaded: [...document.fonts].some(
          (font) => font.family === family && font.status === "loaded"
        ),
      }));
    });

    const stylesheets = await page.evaluate(() =>
      [...document.styleSheets].map((sheet) => ({
        href: sheet.href || "inline stylesheet",
        disabled: sheet.disabled,
      }))
    );

    const responsive = [];
    const screenshots = {};
    const viewportHtmlPaths = {};

    for (const viewport of VIEWPORTS) {
      await page.setViewportSize({
        width: viewport.width,
        height: viewport.height,
      });
      await page.waitForTimeout(450);

      const vpHtmlPath = path.join(sourceDir, `page-${viewport.device}.html`);
      if (viewport.device === "tablet") {
        // Capture tablet DOM inside the standard 810-1199px tablet breakpoint range (900px)
        // while keeping screenshot/layout measurement at the requested 768px viewport.
        await page.setViewportSize({ width: 900, height: viewport.height });
        await page.waitForTimeout(300);
        await fs.writeFile(vpHtmlPath, await page.content(), "utf8");
        await page.setViewportSize({
          width: viewport.width,
          height: viewport.height,
        });
        await page.waitForTimeout(300);
      } else {
        await fs.writeFile(vpHtmlPath, await page.content(), "utf8");
      }
      viewportHtmlPaths[viewport.device] = path.relative(
        process.cwd(),
        vpHtmlPath
      );

      // Merge any viewport-specific <img> / srcset URLs into discovered images
      const vpImages = await page.evaluate(() =>
        [...document.images]
          .map((img) => ({
            src: img.currentSrc || img.src,
            alt: img.alt || "",
            width: img.naturalWidth,
            height: img.naturalHeight,
            loading: img.loading || "auto",
          }))
          .filter((img) => img.src)
      );
      const seenImageSrcs = new Set(images.map((i) => i.src));
      for (const vpImg of vpImages) {
        if (!seenImageSrcs.has(vpImg.src)) {
          seenImageSrcs.add(vpImg.src);
          images.push(vpImg);
        }
      }

      const layoutSnapshot = await inspectLayout();
      responsive.push({
        device: viewport.device,
        ...layoutSnapshot,
      });

      if (captureScreenshots) {
        const shotFile = `original-${viewport.device}.png`;
        const shotPath = path.join(screenshotsDir, shotFile);
        await page.screenshot({ path: shotPath, fullPage: true });
        screenshots[viewport.device] = {
          file: shotFile,
          url: `/api/workspace/${encodeURIComponent(siteFolder)}/screenshots/${shotFile}`,
          width: viewport.width,
          height: layoutSnapshot.document.height,
        };
      }
    }

    const result = {
      title: await page.title(),
      url: finalUrl,
      siteFolder,
      workspaceDir: path.relative(process.cwd(), siteWorkspace),
      sourceHtmlPath: path.relative(process.cwd(), pageHtmlPath),
      viewportHtmlPaths,
      extractedCssPath: path.relative(process.cwd(), extractedCssPath),
      metadata,
      headings: desktop.headings,
      paragraphs: desktop.paragraphs,
      buttons: desktop.buttons,
      navItems: desktop.navItems,
      forms: desktop.forms,
      sections: desktop.sections,
      images,
      inlineSvgs,
      links,
      fonts,
      stylesheets,
      cssMetadata,
      resources: {
        backgroundImages: resources.backgroundImages,
        videos: resources.videos,
        fontFiles: resources.fontFiles,
      },
      layout: {
        viewportWidth: desktop.viewport.width,
        viewportHeight: desktop.viewport.height,
        width: desktop.document.width,
        height: desktop.document.height,
        backgroundColor: desktop.backgroundColor,
        color: desktop.color,
        fontFamily: desktop.fontFamily,
      },
      responsive,
      screenshots,
    };

    await fs.writeFile(
      path.join(siteWorkspace, "inspection.json"),
      JSON.stringify(result, null, 2),
      "utf8"
    );

    return result;
  } finally {
    await browser.close();
  }
}
