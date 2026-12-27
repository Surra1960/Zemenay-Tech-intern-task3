import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { validatePublicUrl } from "../engine/security/urlValidator.js";
import { inspectWebsite } from "../engine/browser/inspectWebsite.js";
import { analyzeWebsite } from "../engine/analysis/analyzeWebsite.js";
import { downloadAssets } from "../engine/assets/downloadAssets.js";
import { generateProject } from "../engine/generator/generateProject.js";
import {
  startGeneratedPreview,
  stopGeneratedPreview,
} from "../engine/runner/projectRunner.js";
import { compareVisuals } from "../engine/compare/compareVisuals.js";

const execFileAsync = promisify(execFile);

async function main() {
  console.log("1. Testing SSRF protection...");
  await assert.rejects(() => validatePublicUrl("http://127.0.0.1:3000"));
  await assert.rejects(() => validatePublicUrl("http://169.254.169.254/latest"));
  await assert.rejects(() => validatePublicUrl("file:///etc/passwd"));
  console.log("   SSRF checks passed.");

  const targetUrl = "https://globaltize.com";
  console.log(`2. Inspecting ${targetUrl}...`);
  const inspection = await inspectWebsite(targetUrl);
  assert.ok(inspection.title, "Expected page title");
  assert.ok(inspection.sections.length > 0, "Expected sections");
  assert.ok(inspection.images.length > 0, "Expected images");
  assert.ok(inspection.resources.fontFiles.length > 0, "Expected font files");
  const hasUnicodeRange = inspection.resources.fontFiles.some((f) => Boolean(f.unicodeRange));
  console.log(
    `   Inspected: title="${inspection.title}", sections=${inspection.sections.length}, images=${inspection.images.length}, fontFiles=${inspection.resources.fontFiles.length}, unicodeRange=${hasUnicodeRange}`
  );

  console.log("3. Analyzing website...");
  const analysis = await analyzeWebsite(inspection);
  assert.ok(analysis.designTokens.tokenPalette.length >= 2, "Expected color tokens");
  console.log(
    `   Analysis: ${analysis.sections.length} sections, ${analysis.components.length} component candidates, ${analysis.designTokens.tokenPalette.length} palette tokens`
  );

  console.log("4. Downloading assets...");
  const assets = await downloadAssets(targetUrl, inspection);
  assert.ok(assets.downloaded > 0, "Expected downloaded assets");
  console.log(
    `   Assets: ${assets.downloaded}/${assets.total} downloaded, ${assets.failed} failed`
  );

  console.log("5. Generating React project...");
  const generated = await generateProject({
    inspection,
    analysis,
    manifestPath: assets.manifestPath,
  });
  assert.equal(generated.toolkitUsed, true, "Expected framer-to-next toolkit to be used");
  console.log(
    `   Generated at ${generated.relativeOutputDir}: ${generated.assetsCopied} assets copied, ${generated.fontsDeclared} @font-face rules`
  );
  console.log(
    `   Toolkit runs: ${generated.toolkitRuns.map((r) => `${r.script}:${r.ok ? "ok" : "fail"}`).join(", ")}`
  );

  console.log("6. Starting generated preview & building standalone project...");
  const preview = await startGeneratedPreview(generated.siteFolder);
  console.log(`   Preview running at ${preview.url}`);

  try {
    console.log("7. Running visual comparison...");
    const comparison = await compareVisuals(generated.siteFolder, preview.url);
    console.log(
      `   Runtime health: healthy=${comparison.runtimeHealth.healthy}, consoleErrors=${comparison.runtimeHealth.consoleErrors.length}, pageErrors=${comparison.runtimeHealth.pageErrors.length}, failedRequests=${comparison.runtimeHealth.failedRequests.length}, loadedFonts=${comparison.runtimeHealth.loadedFontsCount}`
    );
    for (const [vp, data] of Object.entries(comparison.viewports)) {
      console.log(
        `   Viewport ${vp}: similarity=${data.diff?.similarityPercent}% (mismatch=${data.diff?.mismatchPercent}%), orig=${data.diff?.originalDimensions.width}x${data.diff?.originalDimensions.height}, gen=${data.diff?.generatedDimensions.width}x${data.diff?.generatedDimensions.height}`
      );
    }
  } finally {
    stopGeneratedPreview(generated.siteFolder);
    console.log("   Preview stopped.");
  }

  console.log("8. Running standalone `npm run build` in generated project...");
  const isWin = process.platform === "win32";
  await execFileAsync("npm", ["run", "build"], {
    cwd: generated.outputDir,
    shell: isWin,
    timeout: 60000,
  });
  await fs.access(path.join(generated.outputDir, "dist", "index.html"));
  console.log("   Generated project `npm run build` succeeded!");
}

main().catch((err) => {
  console.error("E2E verification failed:", err);
  process.exit(1);
});
