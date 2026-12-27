import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chromium } from "playwright";

function killTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
    });
  } else {
    child.kill("SIGTERM");
  }
}

async function waitForUrl(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return;
    } catch {
      // Wait for server startup
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  const isWin = process.platform === "win32";
  const server = spawn("npm", ["run", "server"], {
    shell: isWin,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const frontend = spawn("npx", ["vite", "--port", "5173", "--host", "127.0.0.1", "--strictPort"], {
    shell: isWin,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const browser = await chromium.launch({ headless: true });

  try {
    await waitForUrl("http://127.0.0.1:3000/api/health");
    await waitForUrl("http://127.0.0.1:5173");

    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });

    await page.goto("http://127.0.0.1:5173", { waitUntil: "networkidle" });
    await page.fill('input[type="url"]', "https://globaltize.com");

    console.log("UI Step 1: Inspect...");
    await page.click('button:has-text("1. Inspect")');
    await page.waitForSelector('text=Inspected https://globaltize.com', { timeout: 60000 });

    console.log("UI Step 2: Analyze...");
    await page.click('button:has-text("2. Analyze")');
    await page.waitForSelector('text=Analysis complete.', { timeout: 15000 });

    console.log("UI Step 3: Download Assets...");
    await page.click('button:has-text("3. Download Assets")');
    await page.waitForSelector('text=Assets ready:', { timeout: 60000 });

    console.log("UI Step 4: Generate React App...");
    await page.click('button:has-text("4. Generate React App")');
    await page.waitForSelector('text=Generated React project at', { timeout: 30000 });

    console.log("UI Step 5: Launch Preview...");
    await page.click('button:has-text("5. Launch Preview")');
    await page.waitForSelector('text=Preview running at', { timeout: 45000 });

    console.log("UI Step 6: Visual Compare...");
    await page.click('button:has-text("6. Visual Compare")');
    await page.waitForSelector('text=Visual comparison complete.', { timeout: 60000 });

    // Verify all 5 tabs render cleanly
    await page.click('button:has-text("Overview & Structure")');
    await page.waitForSelector('text=Website Metadata');
    await page.click('button:has-text("Design Tokens & Analysis")');
    await page.waitForSelector('text=Color Palette Tokens');
    await page.click('button:has-text("Assets & Fonts")');
    await page.waitForSelector('text=Downloaded Assets');
    await page.click('button:has-text("Generated Project")');
    await page.waitForSelector('text=framer-to-next Toolkit Integration');
    await page.click('button:has-text("Visual Comparison")');
    await page.waitForSelector('text=Visual Similarity:');

    // Verify screenshots loaded in Visual Comparison tab
    const brokenShots = await page.evaluate(() =>
      [...document.querySelectorAll(".side-by-side img")].filter(
        (img) => !img.complete || img.naturalWidth === 0
      ).length
    );
    assert.equal(brokenShots, 0, "Expected comparison screenshots to load in UI");

    // Stop preview from UI
    await page.click('button:has-text("Generated Project")');
    await page.click('button:has-text("Stop Preview")');
    await page.waitForSelector('text=Preview server stopped.');

    assert.equal(errors.length, 0, `Unexpected UI console/page errors: ${errors.join("; ")}`);
    console.log("UI end-to-end verification passed with 0 errors!");
  } finally {
    await browser.close();
    killTree(frontend);
    killTree(server);
  }
}

main().catch((err) => {
  console.error("UI verification failed:", err);
  process.exit(1);
});
