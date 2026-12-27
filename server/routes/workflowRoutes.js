import express from "express";
import fs from "node:fs/promises";
import path from "node:path";
import { inspectWebsite } from "../../engine/browser/inspectWebsite.js";
import { downloadAssets } from "../../engine/assets/downloadAssets.js";
import { analyzeWebsite } from "../../engine/analysis/analyzeWebsite.js";
import { generateProject } from "../../engine/generator/generateProject.js";
import {
  startGeneratedPreview,
  stopGeneratedPreview,
  getPreviewStatus,
} from "../../engine/runner/projectRunner.js";
import { compareVisuals } from "../../engine/compare/compareVisuals.js";
import { safeSiteFolder } from "../../engine/security/urlValidator.js";

const router = express.Router();

async function readJsonIfExists(filePath) {
  try {
    const raw = await fs.readFile(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

router.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    message: "Website recreation backend is running.",
  });
});

router.get("/projects", async (_req, res, next) => {
  try {
    const workspaceRoot = path.resolve("workspace");
    await fs.mkdir(workspaceRoot, { recursive: true });
    const entries = await fs.readdir(workspaceRoot, { withFileTypes: true });
    const projects = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(workspaceRoot, entry.name);
      projects.push({
        siteFolder: entry.name,
        hasInspection: await fileExists(path.join(dir, "inspection.json")),
        hasAnalysis: await fileExists(path.join(dir, "analysis.json")),
        hasAssets: await fileExists(path.join(dir, "assets", "manifest.json")),
        hasGenerated: await fileExists(path.join(dir, "generated", "package.json")),
        hasComparison: await fileExists(path.join(dir, "comparison.json")),
        preview: getPreviewStatus(entry.name),
      });
    }

    res.json({ projects });
  } catch (error) {
    next(error);
  }
});

router.get("/projects/:siteFolder", async (req, res, next) => {
  try {
    const siteFolder = safeSiteFolder(req.params.siteFolder);
    const dir = path.resolve("workspace", siteFolder);
    const inspection = await readJsonIfExists(path.join(dir, "inspection.json"));
    const analysis = await readJsonIfExists(path.join(dir, "analysis.json"));
    const manifest = await readJsonIfExists(
      path.join(dir, "assets", "manifest.json")
    );
    const comparison = await readJsonIfExists(path.join(dir, "comparison.json"));

    res.json({
      siteFolder,
      inspection,
      analysis,
      assets: manifest
        ? {
            total: manifest.length,
            downloaded: manifest.filter((a) => a.status === "downloaded").length,
            failed: manifest.filter((a) => a.status === "failed").length,
            assets: manifest,
          }
        : null,
      comparison,
      preview: getPreviewStatus(siteFolder),
    });
  } catch (error) {
    next(error);
  }
});

router.post("/inspect", async (req, res, next) => {
  try {
    const { url } = req.body || {};
    if (!url) {
      return res.status(400).json({ error: "Website URL is required." });
    }
    const result = await inspectWebsite(url);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

router.post("/analyze", async (req, res, next) => {
  try {
    const { siteFolder, inspection: bodyInspection } = req.body || {};
    let inspection = bodyInspection;

    if (!inspection && siteFolder) {
      const folder = safeSiteFolder(siteFolder);
      inspection = await readJsonIfExists(
        path.resolve("workspace", folder, "inspection.json")
      );
    }

    if (!inspection) {
      return res
        .status(400)
        .json({ error: "Inspection data or siteFolder is required." });
    }

    const analysis = await analyzeWebsite(inspection);
    res.json(analysis);
  } catch (error) {
    next(error);
  }
});

router.post("/assets", async (req, res, next) => {
  try {
    const { url, siteFolder } = req.body || {};
    let inspection = null;

    if (siteFolder) {
      const folder = safeSiteFolder(siteFolder);
      inspection = await readJsonIfExists(
        path.resolve("workspace", folder, "inspection.json")
      );
    }

    if (!inspection) {
      if (!url) {
        return res
          .status(400)
          .json({ error: "Website URL or inspected siteFolder is required." });
      }
      inspection = await inspectWebsite(url);
    }

    const targetUrl = url || inspection.url;
    const result = await downloadAssets(targetUrl, inspection);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

router.post("/generate", async (req, res, next) => {
  try {
    const { siteFolder } = req.body || {};
    if (!siteFolder) {
      return res.status(400).json({ error: "siteFolder is required." });
    }

    const folder = safeSiteFolder(siteFolder);
    const dir = path.resolve("workspace", folder);
    const inspection = await readJsonIfExists(path.join(dir, "inspection.json"));
    if (!inspection) {
      return res
        .status(404)
        .json({ error: "Inspection data not found. Run inspection first." });
    }

    let analysis = await readJsonIfExists(path.join(dir, "analysis.json"));
    if (!analysis) {
      analysis = await analyzeWebsite(inspection);
    }

    const manifestPath = path.join(dir, "assets", "manifest.json");
    if (!(await fileExists(manifestPath))) {
      await downloadAssets(inspection.url, inspection);
    }

    const generated = await generateProject({
      inspection,
      analysis,
      manifestPath,
    });
    res.json(generated);
  } catch (error) {
    next(error);
  }
});

router.post("/preview/start", async (req, res, next) => {
  try {
    const { siteFolder } = req.body || {};
    if (!siteFolder) {
      return res.status(400).json({ error: "siteFolder is required." });
    }
    const status = await startGeneratedPreview(siteFolder);
    res.json(status);
  } catch (error) {
    next(error);
  }
});

router.post("/preview/stop", (req, res, next) => {
  try {
    const { siteFolder } = req.body || {};
    if (!siteFolder) {
      return res.status(400).json({ error: "siteFolder is required." });
    }
    const status = stopGeneratedPreview(siteFolder);
    res.json(status);
  } catch (error) {
    next(error);
  }
});

router.get("/preview/status/:siteFolder", (req, res, next) => {
  try {
    res.json(getPreviewStatus(req.params.siteFolder));
  } catch (error) {
    next(error);
  }
});

router.post("/compare", async (req, res, next) => {
  try {
    const { siteFolder } = req.body || {};
    if (!siteFolder) {
      return res.status(400).json({ error: "siteFolder is required." });
    }
    const preview = await startGeneratedPreview(siteFolder);
    const report = await compareVisuals(siteFolder, preview.url);
    res.json(report);
  } catch (error) {
    next(error);
  }
});

router.get("/workspace/:siteFolder/screenshots/:file", async (req, res) => {
  try {
    const siteFolder = safeSiteFolder(req.params.siteFolder);
    const file = path.basename(req.params.file);
    if (!file.endsWith(".png")) {
      return res.status(400).json({ error: "Only PNG screenshots are served." });
    }
    const fullPath = path.resolve(
      "workspace",
      siteFolder,
      "screenshots",
      file
    );
    await fs.access(fullPath);
    res.sendFile(fullPath);
  } catch {
    res.status(404).json({ error: "Screenshot not found." });
  }
});

export default router;
