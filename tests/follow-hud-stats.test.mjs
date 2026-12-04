import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createStatsWorker } from "../src/follow-hud/stats-worker.mjs";

const entry = fileURLToPath(new URL("../src/follow-hud/stats-worker.mjs", import.meta.url));
const row = (type, payload, ms = 0) => JSON.stringify({
  type, payload, timestamp: new Date(Date.UTC(2026, 11, 2) + ms).toISOString(),
}) + "\n";
const event = (type, payload, ms) => row("event_msg", { type, ...payload }, ms);
const start = (turn_id, ms = 0) => event("task_started", { turn_id }, ms);
const finish = (turn_id, duration_ms, time_to_first_token_ms, ms = duration_ms) =>
  event("task_complete", { turn_id, duration_ms, time_to_first_token_ms }, ms);
const model = (turn_id, model = "gpt-6.2-sol") => row("turn_context", { turn_id, model });
const tokens = (input, cached, output) => ({
  input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output,
});
const usage = (total, last = total, window = 1000) => event("token_count", {
  info: { total_token_usage: total, last_token_usage: last, model_context_window: window },
});
const request = (requestId, title = null, threadId = null) => ({ requestId, title, threadId });

describe("local floating HUD worker", () => {
  let home, sessions, db, send;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "codex-hud-fixture-"));
    sessions = join(home, "sessions");
    mkdirSync(sessions);
    db = new DatabaseSync(join(home, "state_5.sqlite"));
    db.exec(`CREATE TABLE threads (
      id TEXT PRIMARY KEY, rollout_path TEXT, name TEXT, title TEXT, first_user_message TEXT,
      updated_at_ms INTEGER, source TEXT, originator TEXT, thread_source TEXT, archived INTEGER
    )`);
    send = createStatsWorker(home);
  });

  afterEach(() => {
    db.close();
    rmSync(home, { recursive: true, force: true });
  });

  function add(id, options = {}) {
    const { label = id, time = 0, content = "", first = null, title = null, path = join(sessions, `${id}.jsonl`),
      source = "vscode", originator = "codex_work_desktop", threadSource = "user", archived = 0 } = options;
    if (!options.path) writeFileSync(path, content);
    db.prepare("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, path, label, title, first, time, source, originator, threadSource, archived);
    return path;
  }

  it("binds a unique exact label, reports ambiguity, and keeps manual binding explicit", () => {
    add("one", { label: "同名", time: 1, content: usage(tokens(10, 5, 2)) });
    add("two", { label: "同名", time: 2, content: usage(tokens(20, 10, 4)) });
    add("three", { label: "单独", time: 3, content: usage(tokens(30, 15, 6)) });
    add("cli", { label: "单独", time: 4, originator: "codex-tui" });
    add("child", { label: "单独", time: 5, threadSource: "agent_created_thread" });
    add("auto", { label: "单独", time: 6, threadSource: "automation" });
    add("archived", { label: "单独", time: 7, archived: 1 });

    expect(send(request(1)).binding).toEqual({ mode: "recent", threadId: "three", title: "单独" });
    expect(send(request(2, "单独")).binding.mode).toBe("matched");
    for (const title of ["同名", "Codex", "", "单", "none' OR 1=1 --"]) {
      const snapshot = send(request(3, title));
      expect(snapshot).toMatchObject({
        binding: { mode: "ambiguous", threadId: null, title: null },
        metrics: { totalTokens: null }, status: "empty",
      });
      expect(snapshot.candidates.map(candidate => candidate.threadId))
        .toEqual(title === "同名" ? ["two", "one", "three"] : ["three", "two", "one"]);
    }
    expect(send(request(4, "同名", "one"))).toMatchObject({
      binding: { mode: "manual", threadId: "one" }, metrics: { totalTokens: 12 }, status: "ok",
    });
    db.exec("UPDATE threads SET archived = 1 WHERE id = 'one'");
    expect(send(request(5, null, "one"))).toMatchObject({ binding: { mode: "none" }, metrics: { totalTokens: null } });
  });

  it("emits only labels, identifiers and numerical metrics through stdin/stdout", () => {
    const prompt = "prompt-must-stay-local";
    add("one", {
      label: null, title: prompt, first: prompt,
      content: row("response_item", { type: "message", content: prompt }) +
        row("response_item", { type: "function_call", arguments: "tool-argument-private" }) + usage(tokens(3, 2, 1)),
    });
    const child = spawnSync(process.execPath, [entry], {
      env: { ...process.env, CODEX_HOME: home }, input: [
        "not JSON", "x".repeat(9 * 1024), JSON.stringify(request(99)), JSON.stringify(request(100, prompt)), "",
      ].join("\n"), encoding: "utf8", timeout: 3000,
    });
    expect(child.status).toBe(0);
    for (const privateText of [home, prompt, "tool-argument-private"]) {
      expect(child.stdout).not.toContain(privateText);
      expect(child.stderr).not.toContain(privateText);
    }
    const [recent, matched] = child.stdout.trim().split("\n").map(JSON.parse);
    expect(recent).toMatchObject({ requestId: 99, binding: { mode: "recent", title: "Untitled" }, status: "ok" });
    expect(matched).toMatchObject({ requestId: 100, binding: { mode: "matched", title: "Untitled" }, status: "ok" });
  });

  it("deduplicates usage checkpoints and measures overlapping tools and real TTFT", () => {
    const first = tokens(100, 80, 20);
    const latest = tokens(400, 180, 40);
    const call = (type, call_id, ms) => row("response_item", { type, call_id }, ms);
    const details = event("item_completed", { turn_id: "second", started_at_ms: Date.UTC(2026, 11, 2) + 1550,
      completed_at_ms: Date.UTC(2026, 11, 2) + 1750, item: { type: "McpToolCall", id: "mcp" } }, 1750);
    add("one", { content: start("first") + model("first") + usage(first) + usage(first) + finish("first", 1000, 113) +
      start("second", 1000) + model("second") + call("function_call", "a", 1100) +
      call("custom_tool_call", "b", 1150) + call("function_call_output", "a", 1350) +
      call("custom_tool_call_output", "b", 1500) + details + usage(latest, tokens(300, 100, 20)) +
      finish("second", 2000, 181, 3000) + finish("second", 2000, 181, 3000),
    });
    const stats = send(request(1)).metrics;
    expect(stats).toMatchObject({
      turns: 2, steps: 2, totalTokens: 440, inputTokens: 400, cachedTokens: 180, outputTokens: 40,
      contextPct: 32, cacheHitPct: 45, peakTps: 20, latestTps: 10, trend: [20, 10],
      turnMs: 3000, modelMs: null, toolMs: 600, ttftMs: 147, partial: false,
    });
    expect(stats.averageTps).toBeCloseTo(40 / 3);
    expect(stats.costUsd).toBeCloseTo((220 * 2 + 180 * 0.1 + 40 * 10) / 1e6, 12);
  });

  it("shows direct completion timings without inferring missing throughput, model, or price", () => {
    add("one", { content: usage(tokens(300, 100, 20)) + finish("missed-start", 900, undefined) });
    expect(send(request(1)).metrics).toMatchObject({
      turns: 1, turnMs: 900, ttftMs: null, modelMs: null, toolMs: null, latestTps: null, costUsd: null,
    });
  });

  it("uses exact per-request rates for the model and long-context tier", () => {
    const first = tokens(280000, 150000, 70);
    const second = tokens(4000, 100, 50);
    const whole = tokens(284000, 150100, 120);
    const firstCost = (130000 * 16 + 150000 * 0.8 + 70 * 60) / 1e6;
    const secondCost = (3900 * 2 + 100 * 0.1 + 50 * 10) / 1e6;
    add("one", { content: start("first") + model("first", "gpt-6.2-astra") + usage(first) + finish("first", 1000, 100) +
      start("second", 1000) + model("second") + usage(whole, second) + finish("second", 1000, 100, 2000),
    });
    expect(send(request(1)).metrics.costUsd).toBeCloseTo(firstCost + secondCost, 12);
    const longSolCost = (130000 * 4 + 150000 * 0.2 + 70 * 15) / 1e6;
    add("two", { time: 1, content: start("first") + model("first") + usage(first) });
    expect(send(request(2)).metrics.costUsd).toBeCloseTo(longSolCost, 12);
    add("three", { time: 2, content: start("first") + model("first", "gpt-6.2-sol-unknown") + usage(first) });
    expect(send(request(3)).metrics.costUsd).toBeNull();
    add("four", { time: 3, content: start("first") + model("first") + usage(whole, second) });
    expect(send(request(4)).metrics.costUsd).toBeNull();
  });

  it("reads complete appended events and resets its state when a session file is replaced", () => {
    const path = add("one", { content: start("first") + usage(tokens(3, 1, 2)) });
    expect(send(request(1)).metrics.totalTokens).toBe(5);
    const partial = usage(tokens(6, 2, 4));
    appendFileSync(path, partial.slice(0, -1));
    expect(send(request(2)).metrics.totalTokens).toBe(5);
    appendFileSync(path, "\n");
    expect(send(request(3)).metrics.totalTokens).toBe(10);
    renameSync(path, path + ".replaced");
    writeFileSync(path, start("other") + usage(tokens(2, 1, 1)));
    expect(send(request(4)).metrics).toMatchObject({ totalTokens: 3, turns: 1, steps: 1 });
    writeFileSync(path, start("another") + usage(tokens(20, 1, 1)) + finish("another", 2000, 42));
    expect(send(request(5)).metrics).toMatchObject({ totalTokens: 21, turns: 1, steps: 1, turnMs: 2000 });
  });

  it("bounds cold scans and preserves the latest cumulative counters with a partial flag", () => {
    const filler = row("response_item", { type: "message", content: "x".repeat(16 * 1024) });
    add("large", { content: start("hidden") + usage(tokens(10, 0, 1)) + filler.repeat(1030) +
      start("visible") + usage(tokens(20, 0, 2)) + finish("visible", 1000, 100),
    });
    expect(send(request(1)).metrics).toMatchObject({ totalTokens: 22, partial: true, costUsd: null, turns: 1, latestTps: null });
  });

  it("keeps only recent samples and reports weighted rate, recent rate and peak", () => {
    let content = "";
    for (let n = 1; n <= 16; n++) {
      const duration = n % 2 ? 1000 : 2000;
      content += start(`turn-${n}`, n * 3000) + usage(tokens(n * 100, n * 10, n * (n + 1) / 2), tokens(100, 10, n)) +
        finish(`turn-${n}`, duration, 100, n * 3000 + duration);
    }
    add("one", { content });
    expect(send(request(1)).metrics).toMatchObject({
      turns: 16, steps: 16, trend: [3, 2, 5, 3, 7, 4, 9, 5, 11, 6, 13, 7, 15, 8], latestTps: 8, peakTps: 15,
    });
    expect(send(request(1)).metrics.averageTps).toBeCloseTo(136 / 24);
  });

  it("refuses rollout paths that escape sessions through directory or file symlinks", () => {
    const outside = join(home, "outside.jsonl");
    writeFileSync(outside, usage(tokens(999, 100, 30)));
    const symlink = join(sessions, "link.jsonl");
    symlinkSync(outside, symlink);
    const directory = join(sessions, "directory-link");
    symlinkSync(home, directory);
    add("one", { path: outside });
    add("two", { path: symlink });
    add("three", { path: join(directory, "outside.jsonl") });
    const result = send(request(1));
    expect(result).toMatchObject({ candidates: [], binding: { mode: "none" }, metrics: { totalTokens: null } });
    renameSync(sessions, sessions + "-moved");
    symlinkSync(sessions + "-moved", sessions);
    expect(send(request(2))).toMatchObject({ candidates: [], status: "unavailable", metrics: { totalTokens: null } });
  });

  it("supports older session metadata without exposing child threads or using a prompt as a label", () => {
    db.exec(`DROP TABLE threads; CREATE TABLE threads (
      id TEXT PRIMARY KEY, rollout_path TEXT, title TEXT, first_user_message TEXT,
      updated_at INTEGER, source TEXT, originator TEXT, has_user_event INTEGER, agent_role TEXT
    )`);
    const insert = db.prepare("INSERT INTO threads VALUES (?, ?, ?, ?, ?, 'vscode', 'Codex Desktop', 1, ?)");
    for (const [id, title, first, updated, role] of [
      ["visible", "Li's session", "Private prompt", 1, null],
      ["private", "Private prompt", "Private prompt", 2, null],
      ["child", "Child", "Private prompt", 3, "executor"],
    ]) {
      const path = join(sessions, `${id}.jsonl`);
      writeFileSync(path, usage(tokens(1, 0, 1)));
      insert.run(id, path, title, first, updated, role);
    }
    expect(send(request(1))).toMatchObject({ binding: { threadId: "private", title: "Untitled" } });
    expect(send(request(2, "Li's session"))).toMatchObject({ binding: { mode: "matched", threadId: "visible" } });
    expect(send(request(3, null, "child"))).toMatchObject({ binding: { mode: "none" }, status: "unavailable" });
  });

  it("follows new rows in WAL and clears data while the database is locked", () => {
    db.exec("PRAGMA journal_mode=WAL");
    add("one", { content: usage(tokens(10, 1, 1)) });
    expect(send(request(1)).metrics.totalTokens).toBe(11);
    add("two", { time: 1, content: usage(tokens(30, 1, 1)) });
    expect(send(request(2)).binding.threadId).toBe("two");
    db.exec("PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE");
    try {
      expect(send(request(3, null, "one"))).toMatchObject({
        binding: { mode: "none" }, status: "unavailable", metrics: { totalTokens: null },
      });
    } finally {
      db.exec("ROLLBACK");
    }
    expect(send(request(4, null, "one")).metrics.totalTokens).toBe(11);
  });
});
