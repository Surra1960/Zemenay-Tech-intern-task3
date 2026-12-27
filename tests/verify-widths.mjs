import { chromium } from "playwright";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import {
  startGeneratedPreview,
  stopGeneratedPreview,
} from "../engine/runner/projectRunner.js";

const WIDTHS = [
  { width: 360, height: 844 },
  { width: 414, height: 844 },
  { width: 600, height: 900 },
  { width: 768, height: 1024 },
  { width: 900, height: 1024 },
  { width: 1024, height: 1024 },
  { width: 1280, height: 900 },
  { width: 1440, height: 900 },
];

function cropPngBuffer(png, width, height) {
  if (png.width === width && png.height === height) return png.data;
  const out = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const srcStart = y * png.width * 4;
    const dstStart = y * width * 4;
    png.data.copy(out, dstStart, srcStart, srcStart + width * 4);
  }
  return out;
}

async function scrollAndSettle(page) {
  const h = await page.evaluate(() => document.documentElement.scrollHeight);
  for (let y = 0; y <= h; y += 700) {
    await page.evaluate((pos) => window.scrollTo(0, pos), y);
    await page.waitForTimeout(100);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(300);
}

async function main() {
  const preview = await startGeneratedPreview("globaltize.com");
  const browser = await chromium.launch({ headless: true });

  try {
    const origPage = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
    });
    await origPage.goto("https://globaltize.com", {
      waitUntil: "networkidle",
      timeout: 60000,
    });
    await scrollAndSettle(origPage);
    await origPage.evaluate(() => document.fonts.ready);

    const genPage = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
    });
    await genPage.goto(preview.url, {
      waitUntil: "networkidle",
      timeout: 30000,
    });
    await genPage.evaluate(() => document.fonts.ready);

    for (const vp of WIDTHS) {
      await origPage.setViewportSize(vp);
      await genPage.setViewportSize(vp);
      await origPage.waitForTimeout(400);
      await genPage.waitForTimeout(400);

      const origBuf = await origPage.screenshot({ fullPage: true });
      const genBuf = await genPage.screenshot({ fullPage: true });
      const origOverflow = await origPage.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      );
      const genOverflow = await genPage.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth
      );

      const origPng = PNG.sync.read(origBuf);
      const genPng = PNG.sync.read(genBuf);
      const cmpW = Math.min(origPng.width, genPng.width);
      const cmpH = Math.min(origPng.height, genPng.height);
      const diffPng = new PNG({ width: cmpW, height: cmpH });

      const mismatched = pixelmatch(
        cropPngBuffer(origPng, cmpW, cmpH),
        cropPngBuffer(genPng, cmpW, cmpH),
        diffPng.data,
        cmpW,
        cmpH,
        { threshold: 0.15 }
      );
      const mismatchPct = ((mismatched / (cmpW * cmpH)) * 100).toFixed(2);
      const simPct = (100 - Number(mismatchPct)).toFixed(2);

      console.log(
        `${vp.width}px: similarity=${simPct}% | orig=${origPng.width}x${origPng.height} (overflow=${origOverflow}) | gen=${genPng.width}x${genPng.height} (overflow=${genOverflow}) | Δh=${genPng.height - origPng.height}px`
      );
    }
  } finally {
    await browser.close();
    stopGeneratedPreview("globaltize.com");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
