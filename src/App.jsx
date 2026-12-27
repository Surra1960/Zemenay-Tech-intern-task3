import { useEffect, useState } from "react";
import VisualComparison from "./components/VisualComparison.jsx";
import { apiUrl } from "./config/api.js";
import "./App.css";

async function postJson(endpoint, body) {
  const response = await fetch(apiUrl(endpoint), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || `Request to ${endpoint} failed.`);
  }
  return data;
}

export default function App() {
  const [url, setUrl] = useState("https://globaltize.com");
  const [projects, setProjects] = useState([]);
  const [siteFolder, setSiteFolder] = useState("");
  const [inspection, setInspection] = useState(null);
  const [analysis, setAnalysis] = useState(null);
  const [assetsResult, setAssetsResult] = useState(null);
  const [generated, setGenerated] = useState(null);
  const [preview, setPreview] = useState(null);
  const [comparison, setComparison] = useState(null);

  const [activeTab, setActiveTab] = useState("overview");
  const [busyStep, setBusyStep] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [error, setError] = useState("");

  async function refreshProjects() {
    try {
      const res = await fetch(apiUrl("/api/projects"));
      if (res.ok) {
        const data = await res.json();
        setProjects(data.projects || []);
      }
    } catch {
      // Backend might still be starting
    }
  }

  useEffect(() => {
    let active = true;
    fetch(apiUrl("/api/projects"))
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && data?.projects) {
          setProjects(data.projects);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  async function loadProject(folder) {
    setError("");
    setBusyStep("load");
    setStatusMessage(`Loading workspace ${folder}...`);
    try {
      const res = await fetch(apiUrl(`/api/projects/${encodeURIComponent(folder)}`));
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load project.");
      setSiteFolder(data.siteFolder);
      setInspection(data.inspection);
      if (data.inspection?.url) setUrl(data.inspection.url);
      setAnalysis(data.analysis);
      setAssetsResult(data.assets);
      setComparison(data.comparison);
      setPreview(data.preview);
      setStatusMessage(`Loaded workspace for ${folder}.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyStep("");
    }
  }

  async function handleInspect() {
    setError("");
    setBusyStep("inspect");
    setStatusMessage("Inspecting website in Chromium...");
    try {
      const data = await postJson("/api/inspect", { url });
      setInspection(data);
      setSiteFolder(data.siteFolder);
      setAnalysis(null);
      setAssetsResult(null);
      setGenerated(null);
      setComparison(null);
      setStatusMessage(`Inspected ${data.url} (${data.sections?.length || 0} sections).`);
      await refreshProjects();
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setBusyStep("");
    }
  }

  async function handleAnalyze(targetFolder = siteFolder) {
    setError("");
    setBusyStep("analyze");
    setStatusMessage("Analyzing structure, design tokens, and components...");
    try {
      const data = await postJson("/api/analyze", { siteFolder: targetFolder });
      setAnalysis(data);
      setStatusMessage("Analysis complete.");
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setBusyStep("");
    }
  }

  async function handleDownloadAssets(targetFolder = siteFolder) {
    setError("");
    setBusyStep("assets");
    setStatusMessage("Downloading images, SVGs, fonts, and videos...");
    try {
      const data = await postJson("/api/assets", {
        url,
        siteFolder: targetFolder,
      });
      setAssetsResult(data);
      setStatusMessage(
        `Assets ready: ${data.downloaded} downloaded, ${data.failed} failed.`
      );
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setBusyStep("");
    }
  }

  async function handleGenerate(targetFolder = siteFolder) {
    setError("");
    setBusyStep("generate");
    setStatusMessage("Generating standalone React project + running framer-to-next...");
    try {
      const data = await postJson("/api/generate", { siteFolder: targetFolder });
      setGenerated(data);
      setStatusMessage(`Generated React project at ${data.relativeOutputDir}`);
      await refreshProjects();
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setBusyStep("");
    }
  }

  async function handleStartPreview(targetFolder = siteFolder) {
    setError("");
    setBusyStep("preview");
    setStatusMessage("Installing dependencies and starting local preview server...");
    try {
      const data = await postJson("/api/preview/start", {
        siteFolder: targetFolder,
      });
      setPreview(data);
      setStatusMessage(`Preview running at ${data.url}`);
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setBusyStep("");
    }
  }

  async function handleStopPreview() {
    setError("");
    try {
      const data = await postJson("/api/preview/stop", { siteFolder });
      setPreview(data);
      setStatusMessage("Preview server stopped.");
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleCompare(targetFolder = siteFolder) {
    setError("");
    setBusyStep("compare");
    setStatusMessage("Capturing generated screenshots and computing visual diff...");
    try {
      const data = await postJson("/api/compare", { siteFolder: targetFolder });
      setComparison(data);
      setPreview({ siteFolder: targetFolder, status: "running", url: data.previewUrl });
      setActiveTab("compare");
      setStatusMessage("Visual comparison complete.");
      return data;
    } catch (err) {
      setError(err.message);
      throw err;
    } finally {
      setBusyStep("");
    }
  }

  async function handleFullPipeline(event) {
    event.preventDefault();
    try {
      const insp = await handleInspect();
      const folder = insp.siteFolder;
      await handleAnalyze(folder);
      await handleDownloadAssets(folder);
      await handleGenerate(folder);
      await handleCompare(folder);
    } catch {
      // Error state is already set by the failing step
    }
  }

  const isBusy = Boolean(busyStep);

  return (
    <main className="app">
      <header className="header">
        <div>
          <h1>Livery Website Recreator</h1>
          <p>
            Inspect live websites with Playwright, mirror assets, integrate{" "}
            <code>framer-to-next</code>, generate a standalone React project,
            and compare visually.
          </p>
        </div>
        {projects.length > 0 && (
          <div className="saved-projects">
            <label>
              Workspace:
              <select
                value={siteFolder}
                onChange={(e) => e.target.value && loadProject(e.target.value)}
                disabled={isBusy}
              >
                <option value="">Select saved project...</option>
                {projects.map((p) => (
                  <option key={p.siteFolder} value={p.siteFolder}>
                    {p.siteFolder}
                    {p.hasGenerated ? " (generated)" : ""}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
      </header>

      <section className="control-panel">
        <form onSubmit={handleFullPipeline} className="url-form">
          <input
            type="url"
            placeholder="https://globaltize.com"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            required
          />
          <button type="submit" className="primary-btn" disabled={isBusy}>
            {isBusy ? `Running (${busyStep})...` : "Recreate Website"}
          </button>
        </form>

        <div className="step-actions">
          <button type="button" onClick={handleInspect} disabled={isBusy}>
            1. Inspect
          </button>
          <button
            type="button"
            onClick={() => handleAnalyze()}
            disabled={isBusy || !siteFolder}
          >
            2. Analyze
          </button>
          <button
            type="button"
            onClick={() => handleDownloadAssets()}
            disabled={isBusy || !siteFolder}
          >
            3. Download Assets
          </button>
          <button
            type="button"
            onClick={() => handleGenerate()}
            disabled={isBusy || !siteFolder}
          >
            4. Generate React App
          </button>
          <button
            type="button"
            onClick={() => handleStartPreview()}
            disabled={isBusy || !siteFolder}
          >
            5. Launch Preview
          </button>
          <button
            type="button"
            onClick={() => handleCompare()}
            disabled={isBusy || !siteFolder}
          >
            6. Visual Compare
          </button>
        </div>

        {statusMessage && <p className="status">{statusMessage}</p>}
        {error && <p className="error">{error}</p>}
      </section>

      {(inspection || analysis || assetsResult || generated || comparison) && (
        <section className="workspace-tabs">
          <nav className="tab-bar">
            {[
              { id: "overview", label: "Overview & Structure" },
              { id: "analysis", label: "Design Tokens & Analysis" },
              { id: "assets", label: "Assets & Fonts" },
              { id: "generated", label: "Generated Project" },
              { id: "compare", label: "Visual Comparison" },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                className={activeTab === tab.id ? "active" : ""}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </nav>

          {activeTab === "overview" && inspection && (
            <div className="tab-content">
              <div className="card-grid">
                <div className="result-card">
                  <h3>Website Metadata</h3>
                  <p><strong>Title:</strong> {inspection.title}</p>
                  <p><strong>URL:</strong> {inspection.url}</p>
                  <p>
                    <strong>Desktop Document:</strong>{" "}
                    {inspection.layout?.width}×{inspection.layout?.height}px
                  </p>
                  <p><strong>Body Font:</strong> {inspection.layout?.fontFamily}</p>
                </div>
                <div className="result-card">
                  <h3>Discovered Elements</h3>
                  <p><strong>Sections:</strong> {inspection.sections?.length || 0}</p>
                  <p><strong>Headings:</strong> {inspection.headings?.length || 0}</p>
                  <p><strong>Images (incl. srcset):</strong> {inspection.images?.length || 0}</p>
                  <p><strong>Font Files:</strong> {inspection.resources?.fontFiles?.length || 0}</p>
                  <p><strong>Background Images:</strong> {inspection.resources?.backgroundImages?.length || 0}</p>
                </div>
              </div>

              <div className="result-card">
                <h3>Responsive Breakpoints</h3>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Device</th>
                      <th>Viewport</th>
                      <th>Document</th>
                      <th>Overflow</th>
                      <th>Sections</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(inspection.responsive || []).map((r) => (
                      <tr key={r.device}>
                        <td>{r.device}</td>
                        <td>{r.viewport?.width}×{r.viewport?.height}</td>
                        <td>{r.document?.width}×{r.document?.height}</td>
                        <td>{r.horizontalOverflow ? "Yes" : "No"}</td>
                        <td>{r.sections?.length || 0}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {activeTab === "analysis" && (
            <div className="tab-content">
              {!analysis ? (
                <div className="empty-state">Run Step 2 (Analyze) to view tokens and component candidates.</div>
              ) : (
                <div className="card-grid">
                  <div className="result-card">
                    <h3>Color Palette Tokens</h3>
                    <div className="swatch-list">
                      {(analysis.designTokens?.tokenPalette || []).map((c) => (
                        <div key={c.token} className="swatch-item">
                          <span
                            className="swatch-box"
                            style={{ backgroundColor: c.hex }}
                          />
                          <div>
                            <code>{c.token}</code>
                            <div>{c.hex} ({c.role})</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="result-card">
                    <h3>Component Candidates</h3>
                    <ul>
                      {(analysis.components || []).map((comp, idx) => (
                        <li key={idx}>
                          <strong>{comp.name}</strong> ({comp.role}) — {comp.instances} instance(s)
                        </li>
                      ))}
                    </ul>
                    <h4>Typography Scale</h4>
                    <ul>
                      {Object.entries(analysis.designTokens?.typography?.scale || {}).map(
                        ([tag, info]) => (
                          <li key={tag}>
                            <strong>{tag.toUpperCase()}</strong>: {info.fontSize} / {info.fontWeight} ({info.fontFamily})
                          </li>
                        )
                      )}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === "assets" && (
            <div className="tab-content">
              {!assetsResult ? (
                <div className="empty-state">Run Step 3 (Download Assets) to mirror local assets.</div>
              ) : (
                <div className="result-card">
                  <h3>
                    Downloaded Assets ({assetsResult.downloaded} / {assetsResult.total} succeeded, {assetsResult.failed} failed)
                  </h3>
                  <ul className="asset-list">
                    {(assetsResult.assets || []).slice(0, 60).map((asset, idx) => (
                      <li key={idx}>
                        <span className={`badge ${asset.status}`}>{asset.type}</span>{" "}
                        <code>{asset.filename || asset.error}</code> —{" "}
                        <span className="muted">{asset.originalUrl}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {activeTab === "generated" && (
            <div className="tab-content">
              <div className="result-card">
                <h3>Generated React Project</h3>
                <p>
                  <strong>Location:</strong>{" "}
                  <code>{generated?.relativeOutputDir || `workspace/${siteFolder}/generated`}</code>
                </p>
                {preview?.status === "running" ? (
                  <div className="preview-banner">
                    <span>
                      Preview running at{" "}
                      <a href={preview.url} target="_blank" rel="noreferrer">
                        {preview.url}
                      </a>
                    </span>
                    <button type="button" onClick={handleStopPreview}>
                      Stop Preview
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="primary-btn"
                    onClick={() => handleStartPreview()}
                    disabled={isBusy || !siteFolder}
                  >
                    Launch Local Preview
                  </button>
                )}

                {generated?.toolkitRuns?.length > 0 && (
                  <>
                    <h4>framer-to-next Toolkit Integration</h4>
                    <ul>
                      {generated.toolkitRuns.map((run, idx) => (
                        <li key={idx}>
                          <code>{run.script}.mjs</code>: {run.ok ? "OK" : `Failed (${run.stderr})`}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            </div>
          )}

          {activeTab === "compare" && (
            <div className="tab-content">
              <VisualComparison comparison={comparison} />
            </div>
          )}
        </section>
      )}
    </main>
  );
}
