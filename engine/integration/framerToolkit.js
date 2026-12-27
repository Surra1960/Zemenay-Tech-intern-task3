import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * Resolve the lecturer's untouched framer-to-next toolkit directory.
 */
export function getToolkitRoot() {
  return path.resolve("..", "framer-to-next", "framer-to-next");
}

/**
 * Verify that the lecturer's toolkit is present without modifying it.
 */
export async function checkToolkitAvailable() {
  const root = getToolkitRoot();
  const binPath = path.join(root, "bin", "framer-to-next.mjs");
  try {
    await fs.access(binPath);
    return { available: true, root, binPath };
  } catch {
    return { available: false, root, binPath };
  }
}

/**
 * Run a single script from the lecturer's framer-to-next toolkit inside `cwd`.
 */
export async function runToolkitScript(scriptName, args = [], cwd = process.cwd()) {
  const toolkitRoot = getToolkitRoot();
  const scriptPath = path.join(toolkitRoot, "scripts", `${scriptName}.mjs`);

  await fs.access(scriptPath);

  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [scriptPath, ...args],
      {
        cwd: path.resolve(cwd),
        timeout: 60000,
        maxBuffer: 10 * 1024 * 1024,
      }
    );
    return {
      script: scriptName,
      ok: true,
      stdout: stdout.trim(),
      stderr: stderr.trim(),
    };
  } catch (error) {
    return {
      script: scriptName,
      ok: false,
      stdout: (error.stdout || "").trim(),
      stderr: (error.stderr || error.message || "").trim(),
      code: error.code,
    };
  }
}
