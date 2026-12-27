import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import {
  fetchWithSafeRedirects,
  safeSiteFolder,
  validatePublicUrl,
} from "../security/urlValidator.js";

const MAX_FILE_SIZE = 20 * 1024 * 1024;
const CONCURRENCY = 8;

const extensions = {
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/svg+xml": ".svg",
  "image/x-icon": ".ico",
  "image/vnd.microsoft.icon": ".ico",
  "image/avif": ".avif",

  "font/woff": ".woff",
  "font/woff2": ".woff2",
  "application/font-woff": ".woff",
  "application/font-woff2": ".woff2",
  "application/x-font-woff": ".woff",
  "font/ttf": ".ttf",
  "application/x-font-ttf": ".ttf",
  "font/otf": ".otf",
  "application/vnd.ms-opentype": ".otf",
  "application/font-sfnt": ".ttf",

  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/ogg": ".ogv",
  "video/quicktime": ".mov",
};

const ALLOWED_PATH_EXTENSIONS = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".gif",
  ".svg",
  ".ico",
  ".avif",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".mp4",
  ".webm",
  ".ogv",
  ".mov",
]);

function inferExtension(contentType, assetUrl) {
  if (extensions[contentType]) {
    return extensions[contentType];
  }
  const urlExt = path.extname(assetUrl.pathname).toLowerCase();
  if (
    (contentType === "application/octet-stream" ||
      contentType === "binary/octet-stream" ||
      contentType === "text/plain" ||
      !contentType) &&
    ALLOWED_PATH_EXTENSIONS.has(urlExt)
  ) {
    return urlExt === ".jpeg" ? ".jpg" : urlExt;
  }
  return null;
}

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;

  async function next() {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await worker(items[index], index);
    }
  }

  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    () => next()
  );
  await Promise.all(workers);
  return results;
}

export async function downloadAssets(targetUrl, inspection) {
  const site = await validatePublicUrl(targetUrl);
  const siteFolder = safeSiteFolder(site.hostname);

  const outputDir = path.resolve("workspace", siteFolder, "assets");
  await fs.mkdir(outputDir, { recursive: true });

  const resources = inspection.resources || {};

  const discovered = [
    ...(inspection.images || []).map((image) => ({
      url: image.src,
      alt: image.alt || "",
      type: "image",
    })),

    ...(resources.backgroundImages || []).map((image) => ({
      url: image.url,
      alt: "",
      type: "background-image",
    })),

    ...(resources.fontFiles || []).map((font) => ({
      url: font.url,
      alt: font.family || "",
      type: "font",
      fontWeight: font.weight || "normal",
      fontStyle: font.style || "normal",
      fontDisplay: font.display || "swap",
      unicodeRange: font.unicodeRange || "",
    })),

    ...(resources.videos || []).map((video) => ({
      url: video.url,
      alt: "",
      type: video.type || "video",
    })),

    ...(inspection.metadata?.favicon
      ? [
          {
            url: inspection.metadata.favicon,
            alt: "Website favicon",
            type: "favicon",
          },
        ]
      : []),
  ];

  // Deduplicate by URL while merging font metadata if the same font URL appears multiple times
  const uniqueMap = new Map();
  for (const asset of discovered) {
    if (!asset.url || asset.url.startsWith("data:") || asset.url.startsWith("blob:")) {
      continue;
    }
    const existing = uniqueMap.get(asset.url);
    if (!existing) {
      uniqueMap.set(asset.url, asset);
    } else if (asset.type === "font" && asset.unicodeRange && !existing.unicodeRange) {
      existing.unicodeRange = asset.unicodeRange;
    }
  }
  const uniqueAssets = [...uniqueMap.values()];

  const existingFiles = new Set(await fs.readdir(outputDir).catch(() => []));

  const manifest = await runWithConcurrency(
    uniqueAssets,
    CONCURRENCY,
    async (asset) => {
      try {
        const assetUrl = await validatePublicUrl(asset.url);
        const hash = crypto
          .createHash("sha256")
          .update(asset.url)
          .digest("hex")
          .slice(0, 12);

        // Reuse cached file if already downloaded in this workspace
        const cachedFile = [...existingFiles].find((f) =>
          f.startsWith(`${hash}.`)
        );
        if (cachedFile) {
          const localPath = path.join(outputDir, cachedFile);
          const stat = await fs.stat(localPath);
          if (stat.size > 0 && stat.size <= MAX_FILE_SIZE) {
            return {
              originalUrl: asset.url,
              filename: cachedFile,
              localPath: path.relative(process.cwd(), localPath),
              type: asset.type,
              alt: asset.alt,
              fontWeight: asset.fontWeight,
              fontStyle: asset.fontStyle,
              fontDisplay: asset.fontDisplay,
              unicodeRange: asset.unicodeRange,
              contentType: "",
              size: stat.size,
              status: "downloaded",
              cached: true,
            };
          }
        }

        const { response } = await fetchWithSafeRedirects(assetUrl.href, {
          timeoutMs: 30000,
          maxRedirects: 4,
        });

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const contentType = (response.headers.get("content-type") || "")
          .split(";")[0]
          .trim()
          .toLowerCase();

        const extension = inferExtension(contentType, assetUrl);

        if (!extension) {
          throw new Error(
            `Unsupported resource type: ${contentType || "unknown"}`
          );
        }

        const declaredSize = Number(
          response.headers.get("content-length") || 0
        );

        if (declaredSize > MAX_FILE_SIZE) {
          throw new Error("Resource exceeds the 20 MB size limit.");
        }

        const buffer = Buffer.from(await response.arrayBuffer());

        if (buffer.length > MAX_FILE_SIZE) {
          throw new Error("Resource exceeds the 20 MB size limit.");
        }

        const filename = `${hash}${extension}`;
        const localPath = path.join(outputDir, filename);

        await fs.writeFile(localPath, buffer);

        return {
          originalUrl: asset.url,
          filename,
          localPath: path.relative(process.cwd(), localPath),
          type: asset.type,
          alt: asset.alt,
          fontWeight: asset.fontWeight,
          fontStyle: asset.fontStyle,
          fontDisplay: asset.fontDisplay,
          unicodeRange: asset.unicodeRange,
          contentType,
          size: buffer.length,
          status: "downloaded",
        };
      } catch (error) {
        return {
          originalUrl: asset.url,
          type: asset.type,
          alt: asset.alt,
          fontWeight: asset.fontWeight,
          fontStyle: asset.fontStyle,
          fontDisplay: asset.fontDisplay,
          unicodeRange: asset.unicodeRange,
          status: "failed",
          error: error.message,
        };
      }
    }
  );

  const manifestPath = path.join(outputDir, "manifest.json");

  await fs.writeFile(
    manifestPath,
    JSON.stringify(manifest, null, 2),
    "utf8"
  );

  return {
    outputDir: path.relative(process.cwd(), outputDir),
    manifestPath: path.relative(process.cwd(), manifestPath),
    total: manifest.length,
    downloaded: manifest.filter((asset) => asset.status === "downloaded").length,
    failed: manifest.filter((asset) => asset.status === "failed").length,
    assets: manifest,
  };
}
