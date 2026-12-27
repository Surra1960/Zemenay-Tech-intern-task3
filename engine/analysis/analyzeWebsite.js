import fs from "node:fs/promises";
import path from "node:path";

/**
 * Convert an rgb(...) or rgba(...) string to #rrggbb if opaque, or return null.
 */
function rgbToHex(value) {
  if (!value || typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed.startsWith("#")) {
    if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
      return (
        "#" +
        trimmed[1] +
        trimmed[1] +
        trimmed[2] +
        trimmed[2] +
        trimmed[3] +
        trimmed[3]
      );
    }
    if (/^#[0-9a-f]{6}$/i.test(trimmed)) {
      return trimmed;
    }
    return null;
  }

  const m = trimmed.match(
    /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([\d.]+))?\s*\)$/
  );
  if (!m) return null;
  const alpha = m[4] !== undefined ? Number(m[4]) : 1;
  if (alpha === 0) return null;
  if (alpha < 0.99) return null; // keep solid colors for hex token palette

  const toHex = (n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, "0");
  return `#${toHex(m[1])}${toHex(m[2])}${toHex(m[3])}`;
}

function classifySectionRole(section, index, total) {
  const hint = `${section.tag} ${section.id} ${section.framerName} ${section.ariaLabel} ${section.headingText}`.toLowerCase();
  if (section.tag === "header" || section.tag === "nav" || hint.includes("nav") || hint.includes("header")) {
    return "navigation";
  }
  if (section.tag === "footer" || hint.includes("footer")) {
    return "footer";
  }
  if (index === 0 || (section.bounds?.y ?? 9999) < 300 || hint.includes("hero")) {
    return "hero";
  }
  if (hint.includes("pricing") || hint.includes("plan")) return "pricing";
  if (hint.includes("faq") || hint.includes("question")) return "faq";
  if (hint.includes("testimonial") || hint.includes("review")) return "testimonials";
  if (hint.includes("feature") || hint.includes("service") || hint.includes("benefit")) return "features";
  if (hint.includes("contact") || hint.includes("cta") || index === total - 2) return "cta";
  return "content";
}

export async function analyzeWebsite(inspection) {
  if (!inspection || typeof inspection !== "object") {
    throw new Error("Inspection data is required for analysis.");
  }

  // 1. Color palette from computed styles + extracted CSS
  const colorCounts = new Map();
  const addColor = (raw, weight = 1) => {
    const hex = rgbToHex(raw);
    if (!hex) return;
    colorCounts.set(hex, (colorCounts.get(hex) || 0) + weight);
  };

  addColor(inspection.layout?.backgroundColor, 5);
  addColor(inspection.layout?.color, 5);

  for (const h of inspection.headings || []) {
    addColor(h.styles?.color, 3);
    addColor(h.styles?.backgroundColor, 1);
  }
  for (const b of inspection.buttons || []) {
    addColor(b.styles?.backgroundColor, 3);
    addColor(b.styles?.color, 2);
  }
  for (const s of inspection.sections || []) {
    addColor(s.styles?.backgroundColor, 2);
    addColor(s.styles?.color, 1);
  }

  if (inspection.extractedCssPath) {
    try {
      const cssText = await fs.readFile(
        path.resolve(inspection.extractedCssPath),
        "utf8"
      );
      const hexMatches = cssText.match(/#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/gi) || [];
      for (const hex of hexMatches) {
        addColor(hex, 1);
      }
    } catch {
      // Optional if extracted CSS file isn't present yet
    }
  }

  const sortedColors = [...colorCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 16)
    .map(([hex, count], idx) => ({
      hex,
      count,
      token:
        idx === 0
          ? "--color-primary-surface"
          : `--color-token-${idx}`,
    }));

  const bgHex = rgbToHex(inspection.layout?.backgroundColor) || "#ffffff";
  const textHex = rgbToHex(inspection.layout?.color) || "#111827";

  const tokenPalette = [
    { token: "--color-bg", hex: bgHex, role: "page-background" },
    { token: "--color-text", hex: textHex, role: "body-text" },
  ];
  const usedHex = new Set([bgHex, textHex]);
  let accentIdx = 1;
  for (const entry of sortedColors) {
    if (usedHex.has(entry.hex)) continue;
    usedHex.add(entry.hex);
    tokenPalette.push({
      token: `--color-brand-${accentIdx++}`,
      hex: entry.hex,
      role: "brand-or-surface",
      count: entry.count,
    });
    if (tokenPalette.length >= 12) break;
  }

  // 2. Typography system
  const typographyScale = {};
  for (const h of inspection.headings || []) {
    if (!typographyScale[h.tag]) {
      typographyScale[h.tag] = {
        fontFamily: h.styles?.fontFamily || "",
        fontSize: h.styles?.fontSize || "",
        fontWeight: h.styles?.fontWeight || "",
        lineHeight: h.styles?.lineHeight || "",
        sample: h.text.slice(0, 80),
      };
    }
  }

  const typography = {
    bodyFontFamily: inspection.layout?.fontFamily || "sans-serif",
    discoveredFamilies: (inspection.fonts || []).map((f) => ({
      family: f.family,
      loaded: f.loaded,
    })),
    fontFilesCount: inspection.resources?.fontFiles?.length || 0,
    scale: typographyScale,
  };

  // 3. Spacing, radii, shadows
  const paddings = new Map();
  const gaps = new Map();
  const radii = new Map();
  for (const s of inspection.sections || []) {
    if (s.styles?.padding && s.styles.padding !== "0px") {
      paddings.set(s.styles.padding, (paddings.get(s.styles.padding) || 0) + 1);
    }
    if (s.styles?.gap && s.styles.gap !== "normal" && s.styles.gap !== "0px") {
      gaps.set(s.styles.gap, (gaps.get(s.styles.gap) || 0) + 1);
    }
    if (s.styles?.borderRadius && s.styles.borderRadius !== "0px") {
      radii.set(
        s.styles.borderRadius,
        (radii.get(s.styles.borderRadius) || 0) + 1
      );
    }
  }
  for (const b of inspection.buttons || []) {
    if (b.styles?.borderRadius && b.styles.borderRadius !== "0px") {
      radii.set(
        b.styles.borderRadius,
        (radii.get(b.styles.borderRadius) || 0) + 1
      );
    }
  }

  const topEntries = (map, limit = 6) =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([value, count]) => ({ value, count }));

  // 4. Sections & component candidates
  const rawSections = inspection.sections || [];
  const sections = rawSections.map((sec, idx) => ({
    index: idx,
    tag: sec.tag,
    role: classifySectionRole(sec, idx, rawSections.length),
    id: sec.id || "",
    framerName: sec.framerName || "",
    headingText: sec.headingText || "",
    textPreview: (sec.text || "").slice(0, 180),
    bounds: sec.bounds,
    display: sec.styles?.display || "",
    backgroundColor: sec.styles?.backgroundColor || "",
    imageCount: sec.imageCount || 0,
  }));

  const roleCounts = new Map();
  for (const sec of sections) {
    roleCounts.set(sec.role, (roleCounts.get(sec.role) || 0) + 1);
  }

  const components = [
    ...([...roleCounts.entries()].map(([role, count]) => ({
      name: `${role.charAt(0).toUpperCase()}${role.slice(1)}Section`,
      role,
      instances: count,
    }))),
    ...(inspection.buttons?.length
      ? [{ name: "ActionButton", role: "interactive", instances: inspection.buttons.length }]
      : []),
    ...(inspection.forms?.length
      ? [{ name: "FormBlock", role: "form", instances: inspection.forms.length }]
      : []),
  ];

  // 5. Layout & responsive patterns
  const displayCounts = new Map();
  for (const sec of rawSections) {
    const d = sec.styles?.display;
    if (d) displayCounts.set(d, (displayCounts.get(d) || 0) + 1);
  }

  const responsiveRules = (inspection.responsive || []).map((r) => ({
    device: r.device,
    viewportWidth: r.viewport?.width,
    documentWidth: r.document?.width,
    documentHeight: r.document?.height,
    horizontalOverflow: Boolean(r.horizontalOverflow),
    sectionCount: r.sections?.length || 0,
  }));

  // 6. Asset associations
  const wideAssets = (inspection.images || [])
    .filter((img) => img.width > 0 && img.height > 0 && img.width / img.height > 5)
    .map((img) => ({
      src: img.src,
      width: img.width,
      height: img.height,
      aspectRatio: Number((img.width / img.height).toFixed(2)),
      likelyRole: "wave-or-divider",
    }));

  const analysis = {
    url: inspection.url,
    title: inspection.title,
    analyzedAt: new Date().toISOString(),
    sections,
    components,
    designTokens: {
      colors: sortedColors,
      tokenPalette,
      typography,
      spacing: {
        paddings: topEntries(paddings),
        gaps: topEntries(gaps),
        borderRadii: topEntries(radii),
      },
    },
    layoutPatterns: {
      documentWidth: inspection.layout?.width || 0,
      documentHeight: inspection.layout?.height || 0,
      displayModes: topEntries(displayCounts),
    },
    assetAssociations: {
      imagesCount: inspection.images?.length || 0,
      backgroundImagesCount:
        inspection.resources?.backgroundImages?.length || 0,
      fontsCount: inspection.resources?.fontFiles?.length || 0,
      videosCount: inspection.resources?.videos?.length || 0,
      inlineSvgsCount: inspection.inlineSvgs?.length || 0,
      decorativeWaves: wideAssets,
    },
    responsiveRules: {
      viewports: responsiveRules,
      mediaQueries: (inspection.cssMetadata?.mediaQueries || []).slice(0, 25),
    },
    interactiveElements: {
      buttonsCount: inspection.buttons?.length || 0,
      linksCount: inspection.links?.length || 0,
      navItemsCount: inspection.navItems?.length || 0,
      formsCount: inspection.forms?.length || 0,
      hoverRulesCount: inspection.cssMetadata?.hoverRules?.length || 0,
      sampleButtons: (inspection.buttons || []).slice(0, 10).map((b) => ({
        text: b.text || b.ariaLabel,
        href: b.href,
      })),
    },
  };

  if (inspection.workspaceDir) {
    const outPath = path.resolve(inspection.workspaceDir, "analysis.json");
    await fs.writeFile(outPath, JSON.stringify(analysis, null, 2), "utf8");
  }

  return analysis;
}
