import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import { VIEWPORTS } from "../browser/inspectWebsite.js";
import { safeSiteFolder } from "../security/urlValidator.js";

function cropPngBuffer(png, width, height) {
  if (png.width === width && png.height === height) {
    return png.data;
  }
  const out = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const srcStart = y * png.width * 4;
    const dstStart = y * width * 4;
    png.data.copy(out, dstStart, srcStart, srcStart + width * 4);
  }
  return out;
}

export async function compareVisuals(rawSiteFolder, previewUrl) {
  const siteFolder = safeSiteFolder(rawSiteFolder);
  const workspaceDir = path.resolve("workspace", siteFolder);
  const screenshotsDir = path.join(workspaceDir, "screenshots");
  await fs.mkdir(screenshotsDir, { recursive: true });

  const browser = await chromium.launch({ headless: true });

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();

    const consoleErrors = [];
    const pageErrors = [];
    const failedRequests = [];

    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(msg.text());
      }
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });
    page.on("response", (res) => {
      if (res.status() >= 400) {
        failedRequests.push({
          url: res.url(),
          status: res.status(),
        });
      }
    });
    page.on("requestfailed", (req) => {
      failedRequests.push({
        url: req.url(),
        error: req.failure()?.errorText || "Request failed",
      });
    });

    await page.goto(previewUrl, { waitUntil: "networkidle", timeout: 30000 });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(600);

    const loadedFontsCount = await page.evaluate(
      () =>
        [...document.fonts].filter((font) => font.status === "loaded").length
    );

    const brokenImagesCount = await page.evaluate(
      () =>
        [...document.images].filter(
          (img) => img.complete && img.naturalWidth === 0
        ).length
    );

    const viewports = {};

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(400);

      const genFile = `generated-${vp.device}.png`;
      const genPath = path.join(screenshotsDir, genFile);
      await page.screenshot({ path: genPath, fullPage: true });

      const origFile = `original-${vp.device}.png`;
      const origPath = path.join(screenshotsDir, origFile);

      const metrics = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        scrollHeight: document.documentElement.scrollHeight,
        horizontalOverflow:
          document.documentElement.scrollWidth > window.innerWidth,
      }));

      let diffResult = null;
      let diffFile = null;

      try {
        const [origBuf, genBuf] = await Promise.all([
          fs.readFile(origPath),
          fs.readFile(genPath),
        ]);
        const origPng = PNG.sync.read(origBuf);
        const genPng = PNG.sync.read(genBuf);

        const cmpWidth = Math.min(origPng.width, genPng.width);
        const cmpHeight = Math.min(origPng.height, genPng.height);

        const diffPng = new PNG({ width: cmpWidth, height: cmpHeight });
        const mismatchedPixels = pixelmatch(
          cropPngBuffer(origPng, cmpWidth, cmpHeight),
          cropPngBuffer(genPng, cmpWidth, cmpHeight),
          diffPng.data,
          cmpWidth,
          cmpHeight,
          { threshold: 0.15 }
        );

        diffFile = `diff-${vp.device}.png`;
        await fs.writeFile(
          path.join(screenshotsDir, diffFile),
          PNG.sync.write(diffPng)
        );

        const totalPixels = cmpWidth * cmpHeight;
        const mismatchPercent = Number(
          ((mismatchedPixels / totalPixels) * 100).toFixed(2)
        );

        diffResult = {
          originalDimensions: { width: origPng.width, height: origPng.height },
          generatedDimensions: { width: genPng.width, height: genPng.height },
          heightDiffPx: genPng.height - origPng.height,
          mismatchedPixels,
          totalPixels,
          mismatchPercent,
          similarityPercent: Number((100 - mismatchPercent).toFixed(2)),
        };
      } catch {
        // Original screenshot may not exist yet if compare was run standalone
      }

      viewports[vp.device] = {
        viewportWidth: vp.width,
        viewportHeight: vp.height,
        metrics,
        originalUrl: `/api/workspace/${encodeURIComponent(
          siteFolder
        )}/screenshots/${origFile}`,
        generatedUrl: `/api/workspace/${encodeURIComponent(
          siteFolder
        )}/screenshots/${genFile}`,
        diffUrl: diffFile
          ? `/api/workspace/${encodeURIComponent(
              siteFolder
            )}/screenshots/${diffFile}`
          : null,
        diff: diffResult,
      };
    }

    const report = {
      siteFolder,
      previewUrl,
      comparedAt: new Date().toISOString(),
      runtimeHealth: {
        consoleErrors,
        pageErrors,
        failedRequests,
        loadedFontsCount,
        brokenImagesCount,
        healthy:
          consoleErrors.length === 0 &&
          pageErrors.length === 0 &&
          failedRequests.length === 0 &&
          brokenImagesCount === 0,
      },
      viewports,
    };

    await fs.writeFile(
      path.join(workspaceDir, "comparison.json"),
      JSON.stringify(report, null, 2),
      "utf8"
    );

    return report;
  } finally {
    await browser.close();
  }
}
