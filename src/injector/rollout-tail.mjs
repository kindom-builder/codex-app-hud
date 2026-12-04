// Live rollout tailing: follow WHERE a conversation's agent actually executes.
//
// Codex records every command execution in the thread's rollout jsonl with the
// exec's working directory ("type":"CommandExecution", cwd as a file:// URL).
// That is the ground truth the thread's recorded cwd lacks — when the agent
// creates and moves into another worktree, state_5.sqlite keeps pointing at
// the original sandbox, but the rollout keeps saying where commands really run.
//
// IMPORTANT parsing rule: session_meta / turn_context lines also carry a bare
// "cwd" — that is the RECORDED cwd (always the sandbox), never use it. Only
// CommandExecution items count.
//
// Perf shape (rollouts reach hundreds of MB):
//   - cold start reads only the last TAIL_BYTES from the end
//   - afterwards, only bytes appended since the last read are consumed
//   - lines are JSON.parsed only when they contain "CommandExecution"
//   - the consumer is notified only when the resolved cwd CHANGES

import { closeSync, existsSync, openSync, readSync, statSync, watch } from "node:fs";

export const TAIL_BYTES = 256 * 1024;
export const MAX_COLD_BYTES = 4 * 1024 * 1024; // cold start scans backwards at most this far
const READ_DEBOUNCE_MS = 1000; // coalesce append bursts; worktree moves are rare, 1s lag is invisible
const MAX_PARTIAL = 5 * 1024 * 1024; // cap a pathological single line

// Extract context/token usage from ONE rollout line, or null.
// token_count events carry: last_token_usage.total_tokens (≈ the CURRENT
// context size of the thread), model_context_window, total_token_usage
// (cumulative spend), and account rate limits.
export function extractTokenInfo(line) {
  if (!line || !line.includes('"token_count"')) return null;
  let j;
  try { j = JSON.parse(line); } catch { return null; }
  const p = j && j.payload;
  if (!p || p.type !== "token_count" || !p.info) return null;
  const used = p.info.last_token_usage?.total_tokens;
  const window = p.info.model_context_window;
  if (!Number.isFinite(used) || !Number.isFinite(window) || window <= 0) return null;
  const out = { used, window, pct: Math.min(100, Math.round((used / window) * 100)) };
  const cum = p.info.total_token_usage?.total_tokens;
  if (Number.isFinite(cum)) out.cumulative = cum;
  // Account rate limits: server-reported, account-GLOBAL. Two accuracy rules
  // learned from real data: (1) label windows by window_minutes — which slot
  // (primary/secondary) holds the 5h vs weekly window has CHANGED across Codex
  // versions; (2) carry the event timestamp so the consumer can keep only the
  // freshest reading across ALL threads (an idle thread's last event may be
  // days old while the account kept burning elsewhere).
  const limits = [];
  for (const slot of ["primary", "secondary"]) {
    const r = p.rate_limits?.[slot];
    if (r && Number.isFinite(r.used_percent)) {
      limits.push({
        pct: r.used_percent,
        winMin: Number.isFinite(r.window_minutes) ? r.window_minutes : null,
        resetsAt: Number.isFinite(r.resets_at) ? r.resets_at : null,
      });
    }
  }
  if (limits.length) out.rate = { ts: typeof j.timestamp === "string" ? j.timestamp : null, limits };
  return out;
}

// Extract the exec cwd from ONE rollout line, or null.
export function extractExecCwd(line) {
  if (!line || !line.includes('"CommandExecution"')) return null;
  let j;
  try { j = JSON.parse(line); } catch { return null; }
  const p = j && j.payload;
  const item =
    p && p.item && p.item.type === "CommandExecution" ? p.item
    : p && p.type === "CommandExecution" ? p
    : null;
  const raw = item && item.cwd;
  if (typeof raw !== "string" || !raw) return null;
  if (raw.startsWith("file://")) {
    try { return decodeURIComponent(new URL(raw).pathname) || null; } catch { return null; }
  }
  return raw.startsWith("/") ? raw : null;
}

export class RolloutTailer {
  // onCwd(path) fires when the latest valid exec cwd changes.
  // onTokens(info) fires when the latest token_count info changes.
  // isValidCwd(path) filters candidates (e.g. "has a .git"); default: exists.
  constructor(path, { onCwd, onTokens, onLines, isValidCwd } = {}) {
    this.path = path;
    this.onCwd = onCwd ?? (() => {});
    this.onTokens = onTokens ?? (() => {});
    this.onLines = onLines;
    this.isValidCwd = isValidCwd ?? ((p) => existsSync(p));
    this.offset = 0;
    this.partial = "";
    this.cwd = null;
    this.tokens = null;
    this.watcher = null;
    this.pending = null;
  }

  start() {
    let size = 0;
    try { size = statSync(this.path).size; } catch { return false; }
    // Cold start: scan backwards in TAIL_BYTES chunks; the newest hit of EACH
    // kind wins. One chunk usually suffices, but the tail can be dominated by
    // other events (a token_count was once found 336KB from EOF), so keep
    // extending — bounded by MAX_COLD_BYTES — until both kinds are found.
    if (size > 0) {
      let cwd = null;
      let tokens = null;
      let end = size;
      let carry = ""; // head partial-line of the LATER chunk; completed by the earlier one
      const floor = Math.max(0, size - MAX_COLD_BYTES);
      while (end > floor && (!cwd || !tokens)) {
        const from = Math.max(floor, end - TAIL_BYTES);
        const lines = (this.#readRange(from, end) + carry).split("\n");
        const first = from > 0 ? 1 : 0; // index 0 is a partial line unless at BOF
        carry = from > 0 ? lines[0] : "";
        for (let i = lines.length - 1; i >= first && (!cwd || !tokens); i--) {
          if (!cwd) {
            const c = extractExecCwd(lines[i]);
            if (c && this.isValidCwd(c)) cwd = c;
          }
          if (!tokens) tokens = extractTokenInfo(lines[i]);
        }
        end = from;
      }
      if (cwd) this.#emitCwd(cwd);
      if (tokens) this.#emitTokens(tokens);
    }
    if (size && this.onLines) {
      const from = Math.max(0, size - MAX_COLD_BYTES);
      const lines = this.#readRange(from, size).split("\n");
      if (from) lines.shift();
      this.partial = lines.pop() ?? "";
      this.onLines(lines, { historyLimited: from > 0 });
    }
    this.offset = size;
    try {
      this.watcher = watch(this.path, () => {
        if (this.pending) return; // coalesce append bursts
        this.pending = setTimeout(() => { this.pending = null; this.drain(); }, READ_DEBOUNCE_MS);
      });
    } catch { /* tailing degrades to cold-start value */ }
    return true;
  }

  // Read appended bytes and process complete lines. Public so tests can drive
  // it deterministically without fs.watch timing.
  drain() {
    let size;
    try { size = statSync(this.path).size; } catch { return; }
    if (size < this.offset) { // truncated/rotated: resync near the end
      this.offset = Math.max(0, size - TAIL_BYTES);
      this.partial = "";
    }
    if (size === this.offset) return;
    const chunk = this.#readRange(this.offset, size);
    this.offset = size;
    this.partial += chunk;
    if (this.partial.length > MAX_PARTIAL) this.partial = this.partial.slice(-MAX_PARTIAL);
    const lines = this.partial.split("\n");
    this.partial = lines.pop() ?? ""; // last piece is incomplete until its newline arrives
    let latestCwd = null;
    let latestTokens = null;
    for (const line of lines) {
      const cwd = extractExecCwd(line);
      if (cwd && this.isValidCwd(cwd)) latestCwd = cwd;
      const t = extractTokenInfo(line);
      if (t) latestTokens = t;
    }
    if (latestCwd) this.#emitCwd(latestCwd);
    if (latestTokens) this.#emitTokens(latestTokens);
    if (lines.length) this.onLines?.(lines);
  }

  stop() {
    if (this.pending) { clearTimeout(this.pending); this.pending = null; }
    try { this.watcher?.close(); } catch { /* already gone */ }
    this.watcher = null;
  }

  #emitCwd(cwd) {
    if (cwd === this.cwd) return;
    this.cwd = cwd;
    this.onCwd(cwd);
  }

  #emitTokens(info) {
    const key = JSON.stringify(info);
    if (key === this.tokensKey) return;
    this.tokensKey = key;
    this.tokens = info;
    this.onTokens(info);
  }

  #readRange(from, to) {
    let fd;
    try {
      fd = openSync(this.path, "r");
      const out = [];
      let pos = from;
      while (pos < to) {
        const buf = Buffer.alloc(Math.min(64 * 1024, to - pos));
        const n = readSync(fd, buf, 0, buf.length, pos);
        if (n <= 0) break;
        out.push(n === buf.length ? buf : buf.subarray(0, n));
        pos += n;
      }
      // decode once after concat — a per-chunk decode could split a multibyte
      // character and corrupt that line's JSON
      return Buffer.concat(out).toString("utf8");
    } catch {
      return "";
    } finally {
      if (fd !== undefined) { try { closeSync(fd); } catch { /* noop */ } }
    }
  }
}
