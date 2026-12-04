// One-time assisted binder for multi-worktree conversations.
//
// A Codex conversation runs in a detached sandbox worktree but may do its real
// work in one or more OUTPUT worktrees (repo/.worktrees/<name>) it created via
// `git worktree add`. Codex records no link from the conversation to those, so
// the overlay would only ever show the sandbox's detached state. This script
// infers each conversation's main output worktree from its rollout log (the
// worktree it referenced most AND last), gates on confidence, and writes a
// binding into the plugin store so the overlay shows the real branch.
//
//   node injector/bind-worktrees.mjs            # dry-run: print proposals
//   node injector/bind-worktrees.mjs --apply    # write HIGH-confidence bindings
//   node injector/bind-worktrees.mjs --bind <threadIdPrefix> <worktreeName>  # manual bind after review
//
// HIGH confidence (auto-bind) is deliberately conservative; everything else is
// listed for you to eyeball (the proposed branch slug makes a wrong guess
// obvious) and bind manually with --bind.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { readGitSnapshot } from "../shared/git.mjs";
import { SessionStore } from "../shared/store.mjs";

const MIN_COUNT = 500; // top worktree must be referenced at least this many times
const MIN_DOMINANCE = 10; // ...and dominate the runner-up by at least this ratio
const STATE_DB = process.env.CODEX_STATE_DB ?? join(homedir(), ".codex", "state_5.sqlite");
import { migrateLegacyData, storePath as STORE } from "../shared/paths.mjs";

migrateLegacyData();
const SESSIONS_DIR = join(homedir(), ".codex", "sessions");

const args = process.argv.slice(2);

// --- confidence classifier (pure, unit-tested) -------------------------------
export function classifyBindingConfidence({ topName, topCount, secondCount, lastName, outputExists }) {
  if (!topName || !outputExists) return "none";
  const lastAgrees = lastName === topName;
  const dominant = topCount >= MIN_DOMINANCE * Math.max(1, secondCount || 0);
  if (lastAgrees && topCount >= MIN_COUNT && dominant) return "high";
  return "low";
}

// --- rollout analysis --------------------------------------------------------
function findRolloutFor(threadId, rolloutPathFromDb) {
  if (rolloutPathFromDb && existsSync(rolloutPathFromDb)) return rolloutPathFromDb;
  // fall back to scanning the sessions tree for rollout-*<id>*.jsonl
  const stack = [SESSIONS_DIR];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.name.includes(threadId) && e.name.endsWith(".jsonl")) return p;
    }
  }
  return null;
}

function analyzeRollout(rolloutPath) {
  let refs;
  try {
    refs = execFileSync("grep", ["-oE", "\\.worktrees/[A-Za-z0-9._-]+", rolloutPath], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
      .split("\n").map((s) => s.trim()).filter(Boolean);
  } catch {
    return null; // grep exits non-zero when no matches
  }
  if (!refs.length) return null;
  const counts = new Map();
  for (const r of refs) counts.set(r, (counts.get(r) || 0) + 1);
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const name = (s) => s.replace(/^\.worktrees\//, "");
  return {
    topName: name(sorted[0][0]),
    topCount: sorted[0][1],
    secondCount: sorted[1] ? sorted[1][1] : 0,
    lastName: name(refs[refs.length - 1]),
  };
}

// Resolve the absolute output-worktree path from the sandbox cwd + worktree name.
function resolveOutputPath(sandboxCwd, worktreeName) {
  try {
    const commonDir = execFileSync("git", ["-C", sandboxCwd, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim();
    const repoRoot = commonDir.replace(/\/\.git\/?$/, "");
    const out = join(repoRoot, ".worktrees", worktreeName);
    return existsSync(out) ? out : null;
  } catch {
    return null;
  }
}

// --- state db ----------------------------------------------------------------
function listSandboxThreads() {
  const sql = `SELECT id || char(9) || cwd || char(9) || coalesce(rollout_path,'') || char(9) || coalesce(nullif(name,''), substr(first_user_message,1,40))
               FROM threads WHERE cwd LIKE '%/.codex/worktrees/%' ORDER BY updated_at_ms DESC;`;
  const out = execFileSync("sqlite3", ["-readonly", `file:${STATE_DB}?mode=ro`, sql], { encoding: "utf8" }).trim();
  if (!out) return [];
  return out.split("\n").map((line) => {
    const [id, cwd, rolloutPath, title] = line.split("\t");
    return { id, cwd, rolloutPath, title: (title || "").trim() };
  });
}

// --- main --------------------------------------------------------------------
async function proposalFor(thread) {
  if (!thread.cwd || !existsSync(thread.cwd)) return { thread, confidence: "none", reason: "sandbox pruned" };
  const rollout = findRolloutFor(thread.id, thread.rolloutPath);
  if (!rollout) return { thread, confidence: "none", reason: "no rollout" };
  const a = analyzeRollout(rollout);
  if (!a) return { thread, confidence: "none", reason: "no output worktree referenced" };
  const outputPath = resolveOutputPath(thread.cwd, a.topName);
  const confidence = classifyBindingConfidence({ ...a, outputExists: !!outputPath });
  let branch = null;
  if (outputPath) {
    const snap = await readGitSnapshot(outputPath);
    branch = snap.state === "ok" ? snap.branch : null;
  }
  return { thread, ...a, outputPath, branch, confidence };
}

async function main() {
  const store = new SessionStore(STORE);

  // manual bind: --bind <threadIdPrefix> <worktreeName>
  if (args[0] === "--bind") {
    const [, prefix, name] = args;
    if (!prefix || !name) { console.error("usage: --bind <threadIdPrefix> <worktreeName>"); process.exit(2); }
    const thread = listSandboxThreads().find((t) => t.id.startsWith(prefix));
    if (!thread) { console.error(`no sandbox thread starts with ${prefix}`); process.exit(2); }
    const outputPath = resolveOutputPath(thread.cwd, name);
    if (!outputPath) { console.error(`output worktree not found: .worktrees/${name}`); process.exit(2); }
    store.ensure({ hostSessionId: thread.id, worktreePath: outputPath, title: thread.title });
    const snap = await readGitSnapshot(outputPath);
    console.log(`bound ${thread.title} → ${outputPath} [${snap.branch ?? "?"}]`);
    return;
  }

  const apply = args.includes("--apply");
  const threads = listSandboxThreads();
  const proposals = [];
  for (const t of threads) proposals.push(await proposalFor(t));

  const high = proposals.filter((p) => p.confidence === "high");
  const low = proposals.filter((p) => p.confidence === "low");

  const fmt = (p) => `  ${p.thread.title.slice(0, 26).padEnd(26)} → ${(p.branch || p.topName || "?").padEnd(32)} ${p.topName ? `(${p.topCount}× top, last=${p.lastName})` : "(" + (p.reason || "") + ")"}`;

  console.log(`\nHIGH confidence — will auto-bind${apply ? " (applying)" : " (dry-run; pass --apply to write)"}:`);
  high.forEach((p) => console.log(fmt(p)));
  if (!high.length) console.log("  (none)");

  console.log(`\nLOW confidence — review, then bind manually with --bind <threadIdPrefix> <worktreeName>:`);
  low.forEach((p) => console.log(`  [${p.thread.id.slice(0, 8)}] ${fmt(p).trim()}`));
  if (!low.length) console.log("  (none)");

  if (apply) {
    for (const p of high) {
      store.ensure({ hostSessionId: p.thread.id, worktreePath: p.outputPath, title: p.thread.title });
    }
    console.log(`\n✓ bound ${high.length} high-confidence conversation(s) into ${STORE}`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
