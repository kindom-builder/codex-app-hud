import { open, realpath, stat } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { isAbsolute, relative, resolve } from "node:path";
import { redactLog } from "./hud-log.mjs";
import { CODEX_APPS, debuggerUrl } from "./cdp-transport.mjs";
import { tokenValues } from "./hud-usage.mjs";

const grouped = promisify(execFile);
const MAX_HISTORY_LOG = 256 * 1024;

export function allowedTarget(target, port) {
  if (target?.type !== "page" || typeof target.id !== "string") return false;
  try {
    const page = new URL(target.url);
    return page.protocol === "app:" && page.hostname === "-" &&
      ["/index.html", "/detached-window.html"].includes(page.pathname) &&
      !page.username && !page.password && !page.port &&
      Boolean(debuggerUrl(target.webSocketDebuggerUrl, port, target.id));
  } catch { return false; }
}

export function commandCategory(command, operations = []) {
  if (operations.some(item => ["read", "search", "list_files"].includes(item?.type))) return "Exploring";
  const firstLine = command.split("\n", 1)[0];
  return /(?:^|\s)(?:pytest|vitest|jest|cargo test|go test|npm test|(?:npm|pnpm|yarn) (?:run )?test(?::[\w-]+)?|node --test|swift test|make test)(?:\s|$)/i
    .test(firstLine) ? "Testing" : "Executing";
}

export function diffStats(diff) {
  if (typeof diff !== "string") return null;
  let added = 0, removed = 0, hunks = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("@@")) hunks = true;
    else if (hunks && line.startsWith("+")) added++;
    else if (hunks && line.startsWith("-")) removed++;
  }
  return hunks ? { added, removed } : null;
}

export function safeDetails(input, limit = 9000) {
  if (input == null) return "";
  let text;
  try {
    text = typeof input === "string" ? input : JSON.stringify(input, (key, value) =>
      /auth|cookie|secret|password|passwd|credential|private.?key|api.?key|token|signature/i.test(key)
        ? "[redacted]" : value, 2);
  } catch { return ""; }
  return redactLog(text).slice(0, limit);
}

function delta(before, after) {
  if (!after || !Number.isSafeInteger(after.total) || before && after.total < before.total) return null;
  const keys = ["total", "input", "cached", "output", "reasoning"];
  const counts = {};
  for (const key of keys) {
    const prior = before ? before[key] : 0;
    if (Number.isSafeInteger(prior) && Number.isSafeInteger(after[key]) && after[key] >= prior) {
      counts[key] = after[key] - prior;
    }
  }
  return counts;
}

export function usagePoints(lines, beginning, since) {
  let previous = null;
  let observed = Boolean(beginning);
  const points = [];
  for (const line of lines) {
    if (!line.includes('"token_count"')) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    if (row.type !== "event_msg" || row.payload?.type !== "token_count") continue;
    const current = tokenValues(row.payload.info?.total_token_usage);
    if (!Number.isSafeInteger(current?.total)) continue;
    const counts = observed ? delta(previous, current) : null;
    observed = true;
    previous = current;
    const time = Date.parse(row.timestamp);
    if (counts?.total > 0 && time >= since) {
      const day = new Date(time);
      const local = [
        day.getFullYear(), String(day.getMonth() + 1).padStart(2, "0"), String(day.getDate()).padStart(2, "0"),
      ].join("-");
      points.push({ date: local, counts });
    }
  }
  return points;
}

function within(base, candidate) {
  const part = relative(base, candidate);
  return Boolean(part) && part !== ".." && !part.startsWith("../") && !isAbsolute(part);
}

function accumulate(target, counts) {
  for (const [key, number] of Object.entries(counts)) target[key] = (target[key] ?? 0) + number;
}

export async function recentUsage(rows, codexDir, now = Date.now()) {
  const since = new Date(now);
  since.setDate(since.getDate() - 6);
  since.setHours(0, 0, 0, 0);
  const days = new Map(), projects = new Map(), sessions = [];
  let truncated = 0, unavailable = 0;
  const sessionsDir = await realpath(resolve(codexDir, "sessions")).catch(() => null);
  for (const row of rows.slice(0, 40)) {
    if (!sessionsDir || typeof row.path !== "string" || !within(sessionsDir, resolve(row.path))) { unavailable++; continue; }
    let file;
    try {
      const path = await realpath(row.path);
      if (!within(sessionsDir, path)) { unavailable++; continue; }
      const info = await stat(path);
      if (!info.isFile()) { unavailable++; continue; }
      const length = Math.min(info.size, MAX_HISTORY_LOG);
      const offset = info.size - length;
      if (offset) truncated++;
      file = await open(path, "r");
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await file.read(buffer, 0, length, offset);
      const lines = buffer.subarray(0, bytesRead).toString("utf8").split("\n");
      const points = usagePoints(lines.slice(offset ? 1 : 0, -1), !offset, since.getTime());
      const totals = {};
      for (const point of points) {
        if (!days.has(point.date)) days.set(point.date, {});
        accumulate(days.get(point.date), point.counts);
        accumulate(totals, point.counts);
      }
      if (!totals.total) continue;
      const project = redactLog(row.project ?? "No project").slice(0, 700).replace(/^~(?=\/)/, homedir());
      if (!projects.has(project)) projects.set(project, {});
      accumulate(projects.get(project), totals);
      sessions.push({ id: row.id, title: redactLog(row.title ?? "Untitled").slice(0, 150), ...totals });
    } catch { unavailable++; }
    finally { if (file) await file.close().catch(() => {}); }
  }
  return {
    days: [...days.entries()].map(([label, totals]) => ({ label, ...totals })).sort((a, b) => b.label.localeCompare(a.label)),
    projects: [...projects.entries()].map(([label, totals]) => ({ label, ...totals })).sort((a, b) => b.total - a.total).slice(0, 16),
    sessions: sessions.sort((a, b) => b.total - a.total).slice(0, 20),
    truncated, unavailable, scanned: Math.min(40, rows.length), since: since.toISOString(),
  };
}

export function displayState(snapshot, childAgents = []) {
  if (snapshot?.execution?.state && ["Waiting", "Recovering", "Compacting"].includes(snapshot.execution.state)) return snapshot.execution;
  const pending = snapshot?.pending?.at(-1);
  if (pending && snapshot.working) return { state: pending.category ?? "Using tools", label: pending.label, since: pending.time };
  if (snapshot?.working && childAgents.some(agent => agent.working)) return { state: "Delegating", label: "A subagent has an open recorded turn", since: snapshot.working.startedAt };
  if (snapshot?.working) return { state: "Working", label: "Turn active", since: snapshot.working.startedAt };
  return snapshot?.execution ?? { state: "Ready" };
}

export async function repositoryDetails(cwd) {
  if (!cwd) return null;
  const git = async args => (await grouped("/usr/bin/git", [
    "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-C", cwd, ...args,
  ], { timeout: 2500, maxBuffer: 1024 * 1024 })).stdout;
  try {
    const [status, log] = await Promise.all([
      git(["status", "--porcelain=v1", "-z", "--untracked-files=normal"]),
      git(["log", "-6", "--format=%h%x09%s"]).catch(() => ""),
    ]);
    const files = [];
    const entries = status.split("\0");
    for (let i = 0; i < entries.length && files.length < 100; i++) {
      const entry = entries[i];
      if (!entry) continue;
      const change = entry.slice(0, 2);
      files.push({ change, path: safeDetails(entry.slice(3), 2000) });
      if (/[RC]/.test(change)) i++;
    }
    const commits = log.trim().split("\n").filter(Boolean).map(line => {
      const separator = line.indexOf("\t");
      return { hash: line.slice(0, separator), title: safeDetails(line.slice(separator + 1), 300) };
    });
    return { files, commits, limited: files.length >= 100 };
  } catch { return null; }
}

export async function macMetrics(helperPath) {
  const snapshot = { hudRss: process.memoryUsage().rss, app: null, battery: null, hudProcesses: null };
  const [processes, battery] = await Promise.allSettled([
    grouped("/bin/ps", ["-axo", "pid=,pcpu=,rss=,command="], { timeout: 1000, maxBuffer: 1024 * 1024 }),
    grouped("/usr/bin/pmset", ["-g", "batt"], { timeout: 1000 }),
  ]);
  if (processes.status === "fulfilled") {
    const entries = processes.value.stdout.split("\n").map(line => line.trim().match(/^(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/)).filter(Boolean);
    const apps = entries.filter(entry => CODEX_APPS.some(({ executable }) => entry[4] === executable || entry[4].startsWith(executable + " ")));
    snapshot.hudProcesses = entries.filter(entry => entry[4].includes(helperPath) && /(?:^|\/)node /.test(entry[4])).length;
    if (apps.length) snapshot.app = {
      processes: apps.length, cpu: apps.reduce((sum, entry) => sum + Number(entry[2]), 0),
      rss: apps.reduce((sum, entry) => sum + Number(entry[3]) * 1024, 0),
    };
  }
  if (battery.status === "fulfilled") {
    const pct = battery.value.stdout.match(/\b(\d{1,3})%/);
    if (pct) snapshot.battery = Number(pct[1]);
  }
  return snapshot;
}
