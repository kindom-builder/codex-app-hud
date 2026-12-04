import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const DEFAULT_TTL_MS = 3000;

/** @type {Map<string, {at: number, snapshot: object}>} */
const cache = new Map();

async function git(worktreePath, args) {
  const { stdout } = await run("git", ["--no-optional-locks", "-c", "core.fsmonitor=false",
    "-c", "core.hooksPath=/dev/null", "-C", worktreePath, ...args], { timeout: 4000 });
  return stdout.trim();
}

/**
 * Read the branch/dirty snapshot for a worktree, with a short TTL cache so
 * widget polling never triggers a Git scan per request.
 *
 * @returns {Promise<{state: "ok"|"unavailable", branch?: string, detached?: boolean, isDirty?: boolean, reason?: string}>}
 */
export async function readGitSnapshot(worktreePath, { ttlMs = DEFAULT_TTL_MS, now = Date.now } = {}) {
  const hit = cache.get(worktreePath);
  if (hit && now() - hit.at < ttlMs) return hit.snapshot;
  const snapshot = await readUncached(worktreePath);
  if (cache.size >= 40) cache.delete(cache.keys().next().value);
  cache.set(worktreePath, { at: now(), snapshot });
  return snapshot;
}

export function clearGitCache() {
  cache.clear();
}

async function readUncached(worktreePath) {
  try {
    const inside = await git(worktreePath, ["rev-parse", "--is-inside-work-tree"]);
    if (inside !== "true") return { state: "unavailable", reason: "not a Git worktree" };
  } catch (err) {
    return { state: "unavailable", reason: shortGitError(err) };
  }

  let branch;
  let detached = false;
  try {
    // symbolic-ref works on unborn branches too (fresh `git init`, no commits yet)
    branch = await git(worktreePath, ["symbolic-ref", "--short", "HEAD"]);
  } catch {
    try {
      const sha = await git(worktreePath, ["rev-parse", "--short", "HEAD"]);
      branch = `detached @ ${sha}`;
      detached = true;
    } catch {
      return { state: "unavailable", reason: "unknown branch" };
    }
  }

  let isDirty = false;
  try {
    isDirty = (await git(worktreePath, ["status", "--porcelain"])) !== "";
  } catch {
    // dirty state is best-effort; branch alone is still a valid snapshot
  }

  // Source repository (main worktree) this checkout belongs to. For a linked
  // worktree, --git-common-dir points at the main repo's .git; its parent is
  // the repo root. This is the "workspace" a Codex worktree was created from.
  let repoPath = null;
  try {
    const commonDir = await git(worktreePath, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (commonDir) repoPath = commonDir.replace(/\/\.git\/?$/, "") || commonDir;
  } catch {
    // repo resolution is best-effort
  }

  return { state: "ok", branch, detached, isDirty, repoPath };
}

function shortGitError(err) {
  const line = String(err?.stderr || err?.message || "git error").split("\n")[0];
  // Never leak filesystem contents beyond the first error line.
  return line.length > 120 ? `${line.slice(0, 117)}...` : line;
}
