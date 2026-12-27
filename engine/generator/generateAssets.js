import fs from "node:fs/promises";
import path from "node:path";

function cssString(value) {
  return JSON.stringify(String(value ?? ""));
}

function fontFormat(filename) {
  const extension = path.extname(filename).toLowerCase();

  const formats = {
    ".woff2": "woff2",
    ".woff": "woff",
    ".ttf": "truetype",
    ".otf": "opentype",
  };

  return formats[extension] || null;
}

export async function generateAssets(manifestPath, outputDir) {
  const absoluteManifestPath = path.resolve(manifestPath);
  const absoluteOutputDir = path.resolve(outputDir);

  const manifest = JSON.parse(
    await fs.readFile(absoluteManifestPath, "utf8")
  );

  if (!Array.isArray(manifest)) {
    throw new Error("Asset manifest must contain an array.");
  }

  const assetsDir = path.join(absoluteOutputDir, "public", "assets");
  const stylesDir = path.join(absoluteOutputDir, "src", "styles");

  await fs.mkdir(assetsDir, { recursive: true });
  await fs.mkdir(stylesDir, { recursive: true });

  const assetMap = {};
  const fontRules = new Map();
  let copied = 0;
  let failed = 0;

  for (const asset of manifest) {
    if (asset.status !== "downloaded" || !asset.filename || !asset.localPath) {
      continue;
    }

    const sourcePath = path.resolve(asset.localPath);
    const destinationPath = path.join(assetsDir, path.basename(asset.filename));

    try {
      await fs.copyFile(sourcePath, destinationPath);

      const publicPath =
        "/assets/" + encodeURIComponent(path.basename(asset.filename));
      assetMap[asset.originalUrl] = publicPath;

      // Also index query-stripped URL as fallback for responsive srcset variants
      try {
        const parsed = new URL(asset.originalUrl);
        if (parsed.search) {
          const baseOnly = `${parsed.origin}${parsed.pathname}`;
          if (!assetMap[baseOnly]) {
            assetMap[baseOnly] = publicPath;
          }
        }
      } catch {
        // Ignore non-URL keys
      }

      copied++;

      if (asset.type === "font" && asset.alt) {
        const format = fontFormat(asset.filename);

        if (!format) continue;

        const family = cssString(asset.alt);
        const weight = String(asset.fontWeight || "normal");
        const style = String(asset.fontStyle || "normal");
        const display = String(asset.fontDisplay || "swap");
        const unicodeRangeLine = asset.unicodeRange
          ? `\n  unicode-range: ${asset.unicodeRange};`
          : "";

        const rule = `@font-face {
  font-family: ${family};
  src: url("${publicPath}") format("${format}");
  font-weight: ${weight};
  font-style: ${style};
  font-display: ${display};${unicodeRangeLine}
}`;

        fontRules.set(
          [
            asset.alt,
            asset.filename,
            weight,
            style,
            asset.unicodeRange || "",
          ].join("|"),
          rule
        );
      }
    } catch (error) {
      failed++;
      console.error(`Could not copy ${asset.filename}: ${error.message}`);
    }
  }

  const fontsCss = [...fontRules.values()].join("\n\n");

  await fs.writeFile(
    path.join(stylesDir, "fonts.css"),
    fontsCss,
    "utf8"
  );

  await fs.writeFile(
    path.join(absoluteOutputDir, "asset-map.json"),
    JSON.stringify(assetMap, null, 2),
    "utf8"
  );

  return {
    outputDir: absoluteOutputDir,
    assetsDir,
    copied,
    failed,
    fonts: fontRules.size,
    assetMapPath: path.join(absoluteOutputDir, "asset-map.json"),
    fontStylesPath: path.join(stylesDir, "fonts.css"),
  };
}
