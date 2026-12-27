import { useState } from "react";
import { apiUrl } from "../config/api.js";

export default function VisualComparison({ comparison }) {
  const [device, setDevice] = useState("desktop");
  const [mode, setMode] = useState("side-by-side");
  const [overlayAlpha, setOverlayAlpha] = useState(50);

  if (!comparison) {
    return (
      <div className="empty-state">
        Run Visual Comparison to capture screenshots of the generated site and
        compare them against the original.
      </div>
    );
  }

  const vp = comparison.viewports?.[device];
  const health = comparison.runtimeHealth || {};

  return (
    <div className="comparison-panel">
      <div className="comparison-toolbar">
        <div className="btn-group">
          {["desktop", "tablet", "mobile"].map((d) => (
            <button
              key={d}
              type="button"
              className={device === d ? "active" : ""}
              onClick={() => setDevice(d)}
            >
              {d.charAt(0).toUpperCase() + d.slice(1)}
            </button>
          ))}
        </div>

        <div className="btn-group">
          {[
            { id: "side-by-side", label: "Side by Side" },
            { id: "overlay", label: "Overlay" },
            { id: "diff", label: "Pixel Diff" },
          ].map((m) => (
            <button
              key={m.id}
              type="button"
              className={mode === m.id ? "active" : ""}
              onClick={() => setMode(m.id)}
            >
              {m.label}
            </button>
          ))}
        </div>

        {mode === "overlay" && (
          <label className="overlay-slider">
            Generated opacity: {overlayAlpha}%
            <input
              type="range"
              min="0"
              max="100"
              value={overlayAlpha}
              onChange={(e) => setOverlayAlpha(Number(e.target.value))}
            />
          </label>
        )}
      </div>

      <div className="health-grid">
        <div className={`health-card ${health.healthy ? "ok" : "warn"}`}>
          <strong>Runtime Status:</strong>{" "}
          {health.healthy ? "Healthy (0 errors)" : "Issues detected"}
        </div>
        <div className="health-card">
          <strong>Loaded Fonts:</strong> {health.loadedFontsCount ?? 0}
        </div>
        <div className="health-card">
          <strong>Broken Requests:</strong> {health.failedRequests?.length ?? 0}
        </div>
        {vp?.diff && (
          <>
            <div className="health-card">
              <strong>Visual Similarity:</strong> {vp.diff.similarityPercent}%
              ({vp.diff.mismatchPercent}% diff)
            </div>
            <div className="health-card">
              <strong>Dimensions:</strong> Orig{" "}
              {vp.diff.originalDimensions.width}×
              {vp.diff.originalDimensions.height} vs Gen{" "}
              {vp.diff.generatedDimensions.width}×
              {vp.diff.generatedDimensions.height} (Δ{vp.diff.heightDiffPx}px)
            </div>
          </>
        )}
      </div>

      {health.failedRequests?.length > 0 && (
        <div className="error-box">
          <strong>Failed Requests ({health.failedRequests.length}):</strong>
          <ul>
            {health.failedRequests.slice(0, 10).map((req, idx) => (
              <li key={idx}>
                {req.status || req.error}: {req.url}
              </li>
            ))}
          </ul>
        </div>
      )}

      {vp && mode === "side-by-side" && (
        <div className="side-by-side">
          <div className="shot-col">
            <h4>Original ({vp.viewportWidth}px)</h4>
            <img src={apiUrl(vp.originalUrl)} alt={`Original ${device}`} />
          </div>
          <div className="shot-col">
            <h4>Generated ({vp.viewportWidth}px)</h4>
            <img src={apiUrl(vp.generatedUrl)} alt={`Generated ${device}`} />
          </div>
        </div>
      )}

      {vp && mode === "overlay" && (
        <div className="overlay-container">
          <img
            className="overlay-base"
            src={apiUrl(vp.originalUrl)}
            alt={`Original ${device}`}
          />
          <img
            className="overlay-top"
            style={{ opacity: overlayAlpha / 100 }}
            src={apiUrl(vp.generatedUrl)}
            alt={`Generated ${device}`}
          />
        </div>
      )}

      {vp && mode === "diff" && (
        <div className="diff-container">
          {vp.diffUrl ? (
            <img src={apiUrl(vp.diffUrl)} alt={`Pixel diff ${device}`} />
          ) : (
            <p>Diff image not available for {device}.</p>
          )}
        </div>
      )}
    </div>
  );
}
