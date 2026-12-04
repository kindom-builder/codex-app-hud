import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { clearGitCache, readGitSnapshot } from "../src/shared/git.mjs";

const cleanups = [];
beforeEach(() => clearGitCache());
afterEach(() => {
  while (cleanups.length) cleanups.pop()();
});

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "cbt-git-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function git(dir, ...args) {
  return execFileSync("git", ["-C", dir, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  }).trim();
}

describe("readGitSnapshot", () => {
  it("reads the branch of a fresh repo (unborn HEAD included)", async () => {
    const dir = tempDir();
    git(dir, "init", "-b", "feat/pip-session-metadata");
    const snap = await readGitSnapshot(dir);
    expect(snap).toMatchObject({ state: "ok", branch: "feat/pip-session-metadata", detached: false });
  });

  it("resolves the source repo path (repoPath = main worktree root)", async () => {
    const dir = tempDir();
    git(dir, "init", "-b", "main");
    const snap = await readGitSnapshot(dir);
    // repoPath is the repo root; realpath may prefix /private on macOS temp dirs
    expect(snap.repoPath).toBeTruthy();
    expect(snap.repoPath.endsWith(dir.split("/").pop())).toBe(true);
  });

  it("reports dirty state", async () => {
    const dir = tempDir();
    git(dir, "init", "-b", "main");
    writeFileSync(join(dir, "a.txt"), "x");
    const snap = await readGitSnapshot(dir);
    expect(snap.isDirty).toBe(true);
  });

  it("labels detached HEAD instead of returning an empty branch", async () => {
    const dir = tempDir();
    git(dir, "init", "-b", "main");
    writeFileSync(join(dir, "a.txt"), "x");
    git(dir, "add", "a.txt");
    git(dir, "commit", "-m", "c1");
    const sha = git(dir, "rev-parse", "--short", "HEAD");
    git(dir, "checkout", "--detach");
    const snap = await readGitSnapshot(dir);
    expect(snap.state).toBe("ok");
    expect(snap.detached).toBe(true);
    expect(snap.branch).toContain(sha);
  });

  it("returns an unavailable state for a non-git directory", async () => {
    const dir = tempDir();
    const snap = await readGitSnapshot(dir);
    expect(snap.state).toBe("unavailable");
    expect(snap.reason).toBeTruthy();
  });

  it("returns an unavailable state for a missing path", async () => {
    const snap = await readGitSnapshot("/nonexistent/cbt-missing");
    expect(snap.state).toBe("unavailable");
  });

  it("serves the cached snapshot within the TTL and refreshes after it", async () => {
    const dir = tempDir();
    git(dir, "init", "-b", "main");
    let clock = 0;
    const now = () => clock;
    const first = await readGitSnapshot(dir, { ttlMs: 3000, now });
    git(dir, "checkout", "-b", "feat/next");
    clock = 1000; // within TTL: stale value served
    const cached = await readGitSnapshot(dir, { ttlMs: 3000, now });
    expect(cached.branch).toBe(first.branch);
    clock = 5000; // past TTL: refreshed
    const fresh = await readGitSnapshot(dir, { ttlMs: 3000, now });
    expect(fresh.branch).toBe("feat/next");
  });
});
