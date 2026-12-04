import { appendFileSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MAX_COLD_BYTES, RolloutTailer, TAIL_BYTES, extractExecCwd, extractTokenInfo } from "../src/injector/rollout-tail.mjs";

const exec = (cwd, extra = "") =>
  JSON.stringify({
    timestamp: "2026-08-24T08:56:23.423Z",
    type: "event_msg",
    payload: {
      type: "item_completed",
      item: { type: "CommandExecution", id: "exec-1", command: ["/bin/zsh", "-lc", "pwd" + extra], cwd },
    },
  }) + "\n";

describe("extractExecCwd", () => {
  it("decodes a CommandExecution file:// cwd", () => {
    expect(extractExecCwd(exec("file:///Users/alex/.codex/worktrees/user-auth").trim()))
      .toBe("/Users/alex/.codex/worktrees/user-auth");
  });

  it("decodes percent-encoded paths", () => {
    expect(extractExecCwd(exec("file:///Users/alex/My%20Repo").trim())).toBe("/Users/alex/My Repo");
  });

  it("accepts a bare absolute path on a CommandExecution item", () => {
    expect(extractExecCwd(exec("/Users/alex/projects/app").trim())).toBe("/Users/alex/projects/app");
  });

  it("IGNORES session_meta / turn_context cwd — that is the recorded sandbox, not an exec", () => {
    const meta = JSON.stringify({ type: "session_meta", payload: { cwd: "/Users/alex/.codex/worktrees/55a1/demo-app" } });
    const turn = JSON.stringify({ type: "turn_context", payload: { cwd: "/Users/alex/.codex/worktrees/55a1/demo-app" } });
    expect(extractExecCwd(meta)).toBeNull();
    expect(extractExecCwd(turn)).toBeNull();
  });

  it("is not fooled by the marker string INSIDE a command's text", () => {
    // command text mentions CommandExecution + a cwd-looking string; the real cwd field wins
    const line = exec("file:///real/place", ' grep \\"cwd\\":\\"file:///fake/place\\" CommandExecution');
    expect(extractExecCwd(line.trim())).toBe("/real/place");
  });

  it("returns null for junk", () => {
    expect(extractExecCwd("not json CommandExecution")).toBeNull();
    expect(extractExecCwd("")).toBeNull();
    expect(extractExecCwd(null)).toBeNull();
  });
});

const tokenLine = (used, window, extra = {}) =>
  JSON.stringify({
    timestamp: extra.ts ?? "2026-08-31T03:40:00.000Z",
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: { total_tokens: extra.cumulative ?? used },
        last_token_usage: { total_tokens: used },
        model_context_window: window,
      },
      rate_limits: extra.ratePct != null
        ? {
            primary: { used_percent: extra.ratePct, window_minutes: 300, resets_at: 1788161684 },
            secondary: extra.rateSecondaryPct != null ? { used_percent: extra.rateSecondaryPct, window_minutes: 10080, resets_at: 1788748484 } : null,
          }
        : undefined,
    },
  }) + "\n";

describe("extractTokenInfo", () => {
  it("computes context usage and carries timestamped, window-labeled rate limits", () => {
    const t = extractTokenInfo(tokenLine(202974, 258400, { cumulative: 21729608, ratePct: 20, rateSecondaryPct: 3 }).trim());
    expect(t).toEqual({
      used: 202974,
      window: 258400,
      pct: 79,
      cumulative: 21729608,
      rate: {
        ts: "2026-08-31T03:40:00.000Z",
        limits: [
          { pct: 20, winMin: 300, resetsAt: 1788161684 },
          { pct: 3, winMin: 10080, resetsAt: 1788748484 },
        ],
      },
    });
  });

  it("caps pct at 100 and tolerates missing rate limits", () => {
    const t = extractTokenInfo(tokenLine(300000, 258400).trim());
    expect(t.pct).toBe(100);
    expect(t.rate).toBeUndefined();
  });

  it("returns null for non-token lines and malformed info", () => {
    expect(extractTokenInfo(exec("file:///a").trim())).toBeNull();
    expect(extractTokenInfo('{"payload":{"type":"token_count","info":{}}}')).toBeNull();
    expect(extractTokenInfo("junk token_count")).toBeNull();
    expect(extractTokenInfo(null)).toBeNull();
  });
});

describe("RolloutTailer", () => {
  let dir, file, seen;
  const tailer = () =>
    new RolloutTailer(file, { isValidCwd: () => true, onCwd: (p) => seen.push(p) });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "cbt-rollout-"));
    file = join(dir, "rollout.jsonl");
    seen = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("cold start picks the LATEST exec cwd from the tail", () => {
    writeFileSync(file, exec("file:///old/place") + exec("file:///new/place"));
    const t = tailer();
    t.start(); t.stop();
    expect(seen).toEqual(["/new/place"]);
  });

  it("cold start extends past the first chunk when a kind is missing (the 336KB-from-EOF case)", () => {
    // exec cwd sits beyond TAIL_BYTES but within MAX_COLD_BYTES; the tail is all filler
    const filler = JSON.stringify({ type: "event_msg", payload: { type: "message", text: "x".repeat(1000) } }) + "\n";
    writeFileSync(file, exec("file:///second/chunk") + filler.repeat(Math.ceil((TAIL_BYTES * 1.5) / filler.length)));
    const t = tailer();
    t.start(); t.stop();
    expect(seen).toEqual(["/second/chunk"]);
  });

  it("cold start gives up beyond MAX_COLD_BYTES", () => {
    const filler = JSON.stringify({ type: "event_msg", payload: { type: "message", text: "x".repeat(1000) } }) + "\n";
    writeFileSync(file, exec("file:///buried/too/deep") + filler.repeat(Math.ceil((MAX_COLD_BYTES + TAIL_BYTES) / filler.length)));
    const t = tailer();
    t.start(); t.stop();
    expect(seen).toEqual([]); // bounded: never reads the whole file
  });

  it("drain() consumes appended lines incrementally and dedupes unchanged cwd", () => {
    writeFileSync(file, exec("file:///a"));
    const t = tailer();
    t.start();
    appendFileSync(file, exec("file:///a") + exec("file:///b"));
    t.drain();
    appendFileSync(file, exec("file:///b"));
    t.drain();
    t.stop();
    expect(seen).toEqual(["/a", "/b"]); // no duplicate notifications
  });

  it("holds a partial line until its newline arrives", () => {
    writeFileSync(file, "");
    const t = tailer();
    t.start();
    const line = exec("file:///split/place");
    appendFileSync(file, line.slice(0, 40));
    t.drain();
    expect(seen).toEqual([]);
    appendFileSync(file, line.slice(40));
    t.drain();
    t.stop();
    expect(seen).toEqual(["/split/place"]);
  });

  it("resyncs after truncation instead of reading garbage", () => {
    writeFileSync(file, exec("file:///a"));
    const t = tailer();
    t.start();
    truncateSync(file, 0);
    // append-only in real life; after a truncation we only promise a resync,
    // detected via a size change (two lines here so sizes can't collide)
    appendFileSync(file, exec("file:///something/else") + exec("file:///fresh"));
    t.drain();
    t.stop();
    expect(seen).toEqual(["/a", "/fresh"]);
  });

  it("tracks token_count alongside cwd, cold start and incremental, change-only", () => {
    const toks = [];
    writeFileSync(file, exec("file:///a") + tokenLine(1000, 10000));
    const t = new RolloutTailer(file, {
      isValidCwd: () => true,
      onCwd: (p) => seen.push(p),
      onTokens: (i) => toks.push(i.pct),
    });
    t.start();
    expect(seen).toEqual(["/a"]);
    expect(toks).toEqual([10]);
    appendFileSync(file, tokenLine(1000, 10000)); // identical → no re-notify
    t.drain();
    appendFileSync(file, tokenLine(5000, 10000) + tokenLine(8000, 10000)); // latest of the burst wins
    t.drain();
    t.stop();
    expect(toks).toEqual([10, 80]);
  });

  it("filters candidates through isValidCwd", () => {
    writeFileSync(file, exec("file:///real") + exec("file:///tmp/oneoff"));
    const t = new RolloutTailer(file, { isValidCwd: (p) => p === "/real", onCwd: (p) => seen.push(p) });
    t.start(); t.stop();
    expect(seen).toEqual(["/real"]);
  });
});
