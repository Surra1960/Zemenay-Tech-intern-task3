import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { safeSiteFolder } from "../security/urlValidator.js";

const execFileAsync = promisify(execFile);
const runningServers = new Map();

function findFreePort(startPort = 4175) {
  return new Promise((resolve, reject) => {
    const tryPort = (port) => {
      const srv = net.createServer();
      srv.unref();
      srv.on("error", () => tryPort(port + 1));
      srv.listen(port, "127.0.0.1", () => {
        const { port: boundPort } = srv.address();
        srv.close(() => resolve(boundPort));
      });
    };
    tryPort(startPort);
    setTimeout(() => reject(new Error("Timed out finding a free port.")), 5000);
  });
}

async function waitForHttpReady(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (res.ok) return true;
    } catch {
      // Server still starting
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new Error(`Generated preview server did not respond within ${timeoutMs}ms.`);
}

export async function startGeneratedPreview(rawSiteFolder) {
  const siteFolder = safeSiteFolder(rawSiteFolder);
  const existing = runningServers.get(siteFolder);
  if (existing && !existing.process.killed) {
    return {
      siteFolder,
      url: existing.url,
      port: existing.port,
      status: "running",
    };
  }

  const generatedDir = path.resolve("workspace", siteFolder, "generated");
  await fs.access(path.join(generatedDir, "package.json"));

  const nodeModulesDir = path.join(generatedDir, "node_modules");
  let needsInstall = false;
  try {
    await fs.access(nodeModulesDir);
  } catch {
    needsInstall = true;
  }

  const isWin = process.platform === "win32";
  if (needsInstall) {
    await execFileAsync("npm", ["install"], {
      cwd: generatedDir,
      shell: isWin,
      timeout: 120000,
      maxBuffer: 10 * 1024 * 1024,
    });
  }

  const port = await findFreePort(4175);
  const url = `http://127.0.0.1:${port}`;

  const child = spawn(
    "npx",
    ["vite", "--port", String(port), "--host", "127.0.0.1", "--strictPort"],
    {
      cwd: generatedDir,
      shell: isWin,
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  let logs = "";
  child.stdout?.on("data", (d) => {
    logs = (logs + d.toString()).slice(-4000);
  });
  child.stderr?.on("data", (d) => {
    logs = (logs + d.toString()).slice(-4000);
  });
  child.on("exit", () => {
    runningServers.delete(siteFolder);
  });

  try {
    await waitForHttpReady(url, 25000);
  } catch (err) {
    child.kill();
    throw new Error(`${err.message}\n${logs}`, { cause: err });
  }

  runningServers.set(siteFolder, {
    process: child,
    url,
    port,
    startedAt: new Date().toISOString(),
  });

  return {
    siteFolder,
    url,
    port,
    status: "running",
    installedDependencies: needsInstall,
  };
}

function killProcessTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
    });
  } else {
    child.kill("SIGTERM");
  }
}

export function stopGeneratedPreview(rawSiteFolder) {
  const siteFolder = safeSiteFolder(rawSiteFolder);
  const entry = runningServers.get(siteFolder);
  if (!entry) {
    return { siteFolder, status: "stopped" };
  }
  killProcessTree(entry.process);
  runningServers.delete(siteFolder);
  return { siteFolder, status: "stopped" };
}

export function getPreviewStatus(rawSiteFolder) {
  const siteFolder = safeSiteFolder(rawSiteFolder);
  const entry = runningServers.get(siteFolder);
  if (!entry) {
    return { siteFolder, status: "stopped", url: null };
  }
  return {
    siteFolder,
    status: "running",
    url: entry.url,
    port: entry.port,
    startedAt: entry.startedAt,
  };
}

export function stopAllPreviews() {
  for (const [siteFolder, entry] of runningServers.entries()) {
    killProcessTree(entry.process);
    runningServers.delete(siteFolder);
  }
}
