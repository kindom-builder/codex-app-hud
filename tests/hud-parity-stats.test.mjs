import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createParityStats } from "../src/follow-hud/parity-stats.mjs";

const root = "01234567-89ab-7abc-8abc-111111111111";
const firstChild = "01234567-89ab-7abc-8abc-222222222222";
const secondChild = "01234567-89ab-7abc-8abc-333333333333";
const time = Date.UTC(2026, 11, 2);
const row = (type, payload, ms = 0) => JSON.stringify({ timestamp: new Date(time + ms).toISOString(), type, payload }) + "\n";
const event = (type, payload, ms) => row("event_msg", { type, ...payload }, ms);
const start = (turn_id, root_turn_id = turn_id) => event("task_started", { turn_id, root_turn_id });
const context = (turn_id, model = "gpt-6.2-sol") => row("turn_context", { turn_id, model });
const tokens = (input, cached, output, reasoning) => ({
  total_tokens: input + output, input_tokens: input, cached_input_tokens: cached, output_tokens: output,
  reasoning_output_tokens: reasoning,
});
const usage = (total, last = total) => event("token_count", { info: { total_token_usage: total, last_token_usage: last } });
const responseUsage = (thread_id, turn_id, thread_token_usage, usage = thread_token_usage) => row("token_usage_record", {
  thread_id, turn_id, response_id: "response-one", thread_token_usage, usage,
});
const toolItem = (thread_id, turn_id, id, start, end) => event("item_completed", {
  turn_id, thread_id, item: { id, type: "CommandExecution", command: "private command" },
  started_at_ms: time + start, completed_at_ms: time + end,
});
const visibleItem = (thread_id, turn_id, id, start, end, count, phase = "commentary") => ({
  thread_id, turn_id, item: { id, type: "AgentMessage", phase, content: "private visible message" },
  content_token_count: count, started_at_ms: time + start, completed_at_ms: time + end,
});
const visibleMessage = (thread, turn, id, start, end, count, phase) =>
  event("item_completed", visibleItem(thread, turn, id, start, end, count, phase), end + 5);

describe("composer parity statistics", () => {
  let home, sessions, db, read;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "codex-hud-parity-"));
    sessions = join(home, "sessions");
    mkdirSync(sessions);
    mkdirSync(join(home, "archived_sessions"));
    db = new DatabaseSync(join(home, "state_5.sqlite"));
    db.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, title TEXT);
             CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT, status TEXT)`);
    read = createParityStats({ home });
  });

  afterEach(() => {
    db.close();
    rmSync(home, { recursive: true, force: true });
  });

  function add(id, content, path = join(sessions, `${id}.jsonl`), title = "Same title") {
    if (content !== null) writeFileSync(path, row("session_meta", { id }) + content);
    db.prepare("INSERT INTO threads (id, rollout_path, title) VALUES (?, ?, ?)").run(id, path, title);
    return path;
  }

  const unavailableRequests = {
    steps: null, averageTps: null, peakTps: null, latestTps: null,
    requests: null, errors: null, modelMs: null, ttftMs: null, trend: [], trendAverageTps: null,
  };

  it("reads only the exact canonical thread and leaves unproven request fields empty", () => {
    const total = tokens(100, 80, 20, 11);
    add(root, start("one") + context("one") + responseUsage(root, "one", total) + usage(total) +
      responseUsage(firstChild, "one", tokens(900, 800, 60, 11)) + start("nested-turn", "one") +
      event("task_started", {}) + event("task_complete", { turn_id: "one", root_turn_id: "one",
        duration_ms: 14000, time_to_first_token_ms: 500, last_agent_message: "private reply" }));
    add(firstChild, usage(tokens(300, 100, 40, 0)), undefined, secondChild);

    expect(read(root)).toMatchObject({ status: "ready", metrics: {
      ...unavailableRequests, turns: 1, totalTokens: 120, inputTokens: 20, cachedTokens: 80,
      outputTokens: 20, reasoningTokens: 11, cacheHitPct: 80, subagents: null,
      live: { state: "idle", lastTurnMs: 14000 },
    } });
    expect(read(root).metrics.costUsd).toBeCloseTo((20 * 2 + 80 * 0.1 + 20 * 10) / 1e6, 12);
    expect(read(firstChild).metrics.reasoningTokens).toBe(0);
    expect(read(secondChild).status).toBe("unavailable");
    for (const hint of ["Same title", root.toUpperCase(), root.slice(0, -1)]) {
      expect(read(hint)).toMatchObject({ status: "unavailable", metrics: { totalTokens: null } });
    }
    expect(read(null)).toMatchObject({ status: "empty", metrics: { totalTokens: null } });
    expect(JSON.stringify(read(root))).not.toContain("private reply");
  });

  it("keeps standard price exact per usage delta and uses explicit tool intervals", () => {
    const a = tokens(280000, 150000, 70, 23);
    const b = tokens(4000, 100, 50, 10);
    const sum = tokens(284000, 150100, 120, 33);
    const call = (type, call_id) => row("response_item", { type, call_id, arguments: "private args" });
    add(root, start("one") + context("one", "gpt-6.1-sol") + usage(a) +
      call("function_call", "a") + call("function_call", "a") + toolItem(root, "one", "a", 90, 270) +
      start("two") + context("two", "gpt-6-astra") + usage(sum, b) +
      call("custom_tool_call", "b") + call("function_call", "unfinished") +
      toolItem(root, "two", "b", 220, 400) + toolItem(root, "two", "b", 220, 400) +
      toolItem(firstChild, "two", "intruder", 10, 4000));
    const metrics = read(root).metrics;
    expect(metrics).toMatchObject({ turns: 2, toolCalls: 3, toolMs: 310, reasoningTokens: 33 });
    const firstPrice = (130000 * 4 + 150000 * 0.2 + 70 * 15) / 1e6;
    const secondPrice = (3900 * 10 + 100 * 1 + 50 * 50) / 1e6;
    expect(metrics.costUsd).toBeCloseTo(firstPrice + secondPrice, 12);
  });

  it("recursively deduplicates children, preserves verified counts, and keeps missing sums unknown", () => {
    add(root, start("parent") + context("parent") + usage(tokens(20, 10, 4)));
    add(firstChild, start("child", "parent") + context("child") + usage(tokens(100, 10, 20)));
    const archivedPath = join(home, "archived_sessions", `${secondChild}.jsonl`);
    add(secondChild, start("nested", "parent") + context("nested") + usage(tokens(20, 18, 3)), archivedPath);
    const edge = db.prepare("INSERT INTO thread_spawn_edges VALUES (?, ?, ?)");
    edge.run(root, firstChild, "open");
    edge.run(firstChild, secondChild, "closed");
    edge.run(root, secondChild, "closed");
    edge.run(secondChild, root, "closed");
    expect(read(root).metrics.subagents).toMatchObject({
      count: 2, totalTokens: 143, combinedTokens: 167, requests: null, toolCalls: 0, cacheHitPct: 23.3,
    });
    expect(read(root).metrics.subagents.costUsd).toBeCloseTo((92 * 2 + 28 * 0.1 + 23 * 10) / 1e6, 12);
    rmSync(archivedPath);
    expect(read(root).metrics.subagents).toMatchObject({
      count: 2, totalTokens: null, combinedTokens: null, requests: null, toolCalls: null, cacheHitPct: null,
      costUsd: null, combinedCostUsd: null,
    });
  });

  it("keeps tool time and cost unknown if there is no execution interval or confirmed rate", () => {
    const call_id = "tool-one";
    add(root, start("one") + context("one", "gpt-6.2-sol-unknown") + usage(tokens(100, 80, 20)) +
      row("response_item", { type: "function_call", call_id }, 100) +
      row("response_item", { type: "function_call_output", call_id }, 600));
    expect(read(root).metrics).toMatchObject({ costUsd: null, toolCalls: 1, toolMs: null });
  });

  it("tracks the newest open tool, transitions through interrupted and idle, and sanitizes the view", () => {
    const call = (type, call_id, name, ms, extra = {}) => row("response_item", {
      type, call_id, name, arguments: "secret command args", ...extra,
    }, ms);
    const path = add(root, event("task_started", { turn_id: "one", started_at: time / 1000 }, 10) +
      row("turn_context", { turn_id: "one", model: "model\u202E-name", effort: "high\u0000", summary: "secret prompt" }, 20) +
      call("function_call", "first", "apply_patch", 30) +
      call("custom_tool_call", "second", "exec_command", 40) +
      call("function_call_output", "first", null, 50) +
      row("response_item", { type: "message", content: "secret message text" }, 60), undefined, "secret title");
    expect(read(root).metrics.live).toMatchObject({
      state: "running", turnStartedAt: time, lastTurnEndedAt: null, lastTurnMs: null,
      activeTool: { name: "exec_command", label: "终端命令", startedAt: time + 40 },
      model: "model-name", effort: "high", lastEventAt: time + 60,
    });
    appendFileSync(path, call("function_call", "third", "read", 70, { namespace: "mcp__example" }) +
      call("custom_tool_call_output", "second", null, 80) +
      call("function_call", "late", "other", 90, { internal_chat_message_metadata_passthrough: { turn_id: "old" } }));
    expect(read(root).metrics.live.activeTool).toEqual({ name: "read", label: "MCP · example", startedAt: time + 70 });
    appendFileSync(path, event("item_completed", { turn_id: "one", item: { id: "third", type: "McpToolCall" } }, 100));
    expect(read(root).metrics.live.activeTool).toBeNull();
    appendFileSync(path, call("web_search_call", "fourth", null, 110) +
      event("turn_aborted", { turn_id: "one", last_agent_message: "secret last agent reply" }, 120));
    expect(read(root).metrics.live).toMatchObject({
      state: "aborted", lastTurnEndedAt: time + 120, lastTurnMs: 120, activeTool: null,
    });
    appendFileSync(path, event("task_complete", { turn_id: "one" }, 130));
    expect(read(root).metrics.live.state).toBe("aborted");
    appendFileSync(path, event("task_started", { turn_id: "two", started_at: time + 2000 }, 2010) +
      call("local_shell_call", "shell", null, 2015) +
      call("custom_tool_call", "raw", "x".repeat(52) + "\u2066", 2020));
    expect(read(root).metrics.live).toMatchObject({
      state: "running", turnStartedAt: time + 2000,
      activeTool: { name: "x".repeat(40), label: "x".repeat(24) },
    });
    appendFileSync(path, call("custom_tool_call_output", "raw", null, 2025) +
      call("local_shell_call_output", "shell", null, 2030));
    expect(read(root).metrics.live.activeTool).toBeNull();
    appendFileSync(path, event("task_complete", { turn_id: "two", completed_at: time / 1000 + 4, duration_ms: 2345 }, 4345));
    expect(read(root).metrics.live).toMatchObject({
      state: "idle", turnStartedAt: time + 2000, lastTurnMs: 2345, lastTurnEndedAt: time + 4000, activeTool: null,
    });
    expect(JSON.stringify(read(root))).not.toMatch(/secret|\\u0000|[\u202E\u2066]/u);
    appendFileSync(path, event("task_started", { turn_id: "three" }, 5000) +
      event("task_cancelled", { turn_id: "three" }, 5100));
    expect(read(root).metrics.live).toMatchObject({ state: "aborted", turnStartedAt: time + 5000 });
  });

  it("uses last request context and identifies quota windows even when a slot is absent", () => {
    const path = add(root, event("token_count", {
      info: {
        total_token_usage: tokens(800_000, 100_000, 1000),
        last_token_usage: tokens(156_000, 150_000, 2720),
        model_context_window: 256_000,
      },
      rate_limits: {
        primary: { used_percent: 40, window_minutes: 300, resets_at: time / 1000 + 7200 },
        secondary: { used_percent: 92.1, window_minutes: 10080 },
      },
    }));
    expect(read(root).metrics.resources).toEqual({
      contextPct: 62, contextUsed: 158_720, contextWindow: 256_000,
      quota: [
        { key: "primary", label: "5 小时", usedPct: 40, resetsAt: time + 7_200_000 },
        { key: "secondary", label: "每周", usedPct: 92.1, resetsAt: null },
      ],
    });
    appendFileSync(path, event("token_count", {
      rate_limits: { primary: { used_percent: 27, window_minutes: 10080 } },
    }, 100));
    expect(read(root)).toMatchObject({ status: "ready", metrics: { resources: {
      contextPct: null, contextUsed: null, contextWindow: null,
      quota: [{ key: "primary", label: "每周", usedPct: 27 }],
    } } });
  });

  it("measures a completed visible message independently for the parent and child own turns", () => {
    const path = add(root, start("main") + visibleMessage(root, "main", "message", 100, 2100, 120));
    add(firstChild, start("child", "main") + visibleMessage(firstChild, "child", "message", 100, 1100, 32));
    db.prepare("INSERT INTO thread_spawn_edges VALUES (?, ?, ?)").run(root, firstChild, "open");
    const rate = { tokensPerSecond: 60, completedAt: time + 2100 };
    const { live, agents, latestTps } = read(root).metrics;
    expect(live.latestVisibleMessageRate).toEqual(rate);
    expect(agents[0].latestVisibleMessageRate).toEqual({ tokensPerSecond: 32, completedAt: time + 1100 });
    expect(latestTps).toBeNull();
    expect(JSON.stringify(read(root))).not.toContain("private visible message");

    appendFileSync(path, row("response_item", { type: "function_call", call_id: "tool", name: "exec_command" }, 2300));
    expect(read(root).metrics.live).toMatchObject({ activeTool: { name: "exec_command" }, latestVisibleMessageRate: rate });
    appendFileSync(path, row("response_item", { type: "function_call_output", call_id: "tool" }, 3300));
    expect(read(root).metrics.live).toMatchObject({ activeTool: null, latestVisibleMessageRate: rate });
    appendFileSync(path, visibleMessage(root, "main", "final", 3450, 4450, 23, "final_answer") +
      event("task_complete", { turn_id: "main", completed_at: time / 1000 + 4 }, 4480));
    const latest = { tokensPerSecond: 23, completedAt: time + 4450 };
    expect(read(root).metrics.live).toMatchObject({ state: "idle", latestVisibleMessageRate: latest });
    appendFileSync(path, start("main") + visibleMessage(root, "main", "late", 5000, 6000, 2));
    expect(read(root).metrics.live).toMatchObject({ state: "idle", latestVisibleMessageRate: latest });
  });

  it("accepts short visible partial answers and retains the first valid sample on duplicates and ties", () => {
    const path = add(root, start("one") + visibleMessage(root, "one", "first", 50, 1050, 15) +
      visibleMessage(root, "one", "latest", 1100, 1600, 1, "partial_answer"));
    const latest = { tokensPerSecond: 2, completedAt: time + 1600 };
    expect(read(root).metrics.live.latestVisibleMessageRate).toEqual(latest);
    appendFileSync(path, event("task_started", { turn_id: "one" }, 1700) +
      visibleMessage(root, "one", "first", 1700, 2300, 100) +
      visibleMessage(root, "one", "latest", 1900, 2800, 100) +
      visibleMessage(root, "one", "older", 500, 1000, 20) +
      visibleMessage(root, "one", "tied", 600, 1600, 100) +
      visibleMessage(root, "one", "older", 2800, 3300, 100));
    expect(read(root).metrics.live.latestVisibleMessageRate).toEqual(latest);
  });

  it("rejects out-of-turn, untyped, and invalid message timings without overwriting a proven sample", () => {
    const path = add(root, event("task_started", { turn_id: "one" }, 100) +
      visibleMessage(root, "one", "valid", 100, 1100, 40));
    const latest = { tokensPerSecond: 40, completedAt: time + 1100 };
    expect(read(root).metrics.live.latestVisibleMessageRate).toEqual(latest);
    const item = visibleItem(root, "one", "invalid", 1200, 2200, 100);
    const { item: message } = item;
    const invalid = [
      { thread_id: firstChild }, { thread_id: undefined }, { turn_id: "old" }, { turn_id: undefined },
      { turn_id: "nested" }, { item: { ...message, id: undefined } },
      { item: { ...message, phase: undefined } }, { item: { ...message, phase: "reasoning" } },
      { item: { ...message, type: "CommandExecution" } }, { content_token_count: 0 },
      { content_token_count: 5.2 }, { content_token_count: 2 ** 53 }, { content_token_count: "100" },
      { started_at_ms: time + 99 }, { started_at_ms: time + 1701 }, { started_at_ms: time + 2200 },
      { started_at_ms: time + 1200.5 }, { completed_at_ms: time + 2200.5 }, { completed_at_ms: time + 2210 },
    ];
    appendFileSync(path, event("task_started", { turn_id: "nested", root_turn_id: "one" }, 1200));
    for (const [index, override] of invalid.entries()) {
      const fields = { ...item, ...override };
      fields.item = { ...fields.item, id: fields.item.id && `invalid-${index}` };
      appendFileSync(path, event("item_completed", fields, 2205));
      expect(read(root).metrics.live.latestVisibleMessageRate, JSON.stringify(override)).toEqual(latest);
    }
    appendFileSync(path, row("response_item", { type: "item_completed", ...item }, 2300));
    expect(read(root).metrics.live.latestVisibleMessageRate).toEqual(latest);
  });

  it.each(["turn_aborted", "task_cancelled"])("clears the sample on %s, and prevents prior turns from reopening", terminal => {
    const path = add(root, start("one") + visibleMessage(root, "one", "same", 100, 1100, 40));
    expect(read(root).metrics.live.latestVisibleMessageRate).toEqual({ tokensPerSecond: 40, completedAt: time + 1100 });
    appendFileSync(path, event("task_started", { turn_id: "two" }, 1200) +
      event("task_started", { turn_id: "one" }, 1300) + visibleMessage(root, "one", "other", 1300, 2300, 20));
    expect(read(root).metrics.live).toMatchObject({ state: "running", turnStartedAt: time + 1200, latestVisibleMessageRate: null });
    appendFileSync(path, visibleMessage(root, "two", "same", 2400, 3400, 30));
    expect(read(root).metrics.live.latestVisibleMessageRate).toEqual({ tokensPerSecond: 30, completedAt: time + 3400 });
    appendFileSync(path, event(terminal, { turn_id: "two" }, 3500) + start("two") +
      visibleMessage(root, "two", "aborted", 3600, 4600, 100) + event("task_complete", { turn_id: "two" }, 4700));
    expect(read(root).metrics.live).toMatchObject({ state: "aborted", latestVisibleMessageRate: null });
  });

  it("preserves current turn usage, cost, and context after replaying a completed earlier start", () => {
    add(root, start("one") + event("task_complete", { turn_id: "one" }, 1000) +
      event("task_started", { turn_id: "two" }, 1200) + row("turn_context", { turn_id: "two", model: "gpt-6.2-sol" }, 1250) +
      event("task_started", { turn_id: "one" }, 1300) +
      event("token_count", { turn_id: "two", info: {
        total_token_usage: tokens(100, 80, 20), last_token_usage: tokens(100, 80, 20), model_context_window: 1000,
      } }, 2300) + visibleMessage(root, "two", "active", 1400, 2400, 30));

    const { live, resources, totalTokens, costUsd } = read(root).metrics;
    expect(live).toMatchObject({ state: "running", latestVisibleMessageRate: { tokensPerSecond: 30, completedAt: time + 2400 } });
    expect(resources).toMatchObject({ contextUsed: 120, contextPct: 12 });
    expect(totalTokens).toBe(120);
    expect(costUsd).toBeCloseTo(0.000248, 12);
  });

  it("clears message attribution when the rollout is truncated or replaced", () => {
    const path = add(root, start("one") + visibleMessage(root, "one", "before", 100, 1100, 40));
    expect(read(root).metrics.live.latestVisibleMessageRate).toEqual({ tokensPerSecond: 40, completedAt: time + 1100 });
    writeFileSync(path, row("session_meta", { id: root }) + start("two"));
    expect(read(root).metrics.live.latestVisibleMessageRate).toBeNull();
    appendFileSync(path, visibleMessage(root, "two", "after", 1200, 2200, 20));
    expect(read(root).metrics.live.latestVisibleMessageRate).toEqual({ tokensPerSecond: 20, completedAt: time + 2200 });
    writeFileSync(`${path}.new`, row("session_meta", { id: root }) + start("three") +
      visibleMessage(root, "two", "late", 2300, 3300, 30));
    renameSync(`${path}.new`, path);
    expect(read(root).metrics.live.latestVisibleMessageRate).toBeNull();
  });

  it("reads seven descendants with guarded metadata, nesting, and independent rollout states", () => {
    db.exec(`ALTER TABLE threads ADD COLUMN agent_nickname TEXT;
      ALTER TABLE threads ADD COLUMN agent_role TEXT;
      ALTER TABLE threads ADD COLUMN model TEXT;
      ALTER TABLE threads ADD COLUMN reasoning_effort TEXT;
      ALTER TABLE threads ADD COLUMN tokens_used INTEGER;
      ALTER TABLE threads ADD COLUMN updated_at_ms INTEGER;`);
    add(root, start("main"));
    const edge = db.prepare("INSERT INTO thread_spawn_edges VALUES (?, ?, ?)");
    const agentIds = Array.from({ length: 7 }, (_, i) => `01234567-89ab-7abc-8abc-44444444444${i}`);
    for (const [i, id] of agentIds.entries()) {
      const begin = event("task_started", { turn_id: "agent-turn" }, i * 10);
      const finish = i >= 3 ? event(i === 6 ? "turn_aborted" : "task_complete", { turn_id: "agent-turn" }, 100) : "";
      add(id, i === 5 ? null : begin + finish);
      edge.run(i === 1 ? agentIds[0] : root, id, i === 5 ? "closed" : "open");
      db.prepare(`UPDATE threads SET agent_nickname = ?, agent_role = ?, model = ?, reasoning_effort = ?,
                  tokens_used = ?, updated_at_ms = ? WHERE id = ?`)
        .run(`Agent\u202E ${i}`, "worker", "fixture-model", "low", i * 100, time + i, id);
    }
    const { agents, subagents } = read(root).metrics;
    expect(subagents).toMatchObject({ count: 7, totalTokens: null });
    expect(agents).toHaveLength(7);
    expect(agents.filter(agent => agent.state === "running")).toHaveLength(3);
    expect(agents.find(agent => agent.id === agentIds[1])).toMatchObject({
      nickname: "Agent 1", role: "worker", model: "fixture-model", effort: "low", depth: 2,
      edgeStatus: "open", state: "running", startedAt: time + 10, endedAt: null, totalTokens: 100, updatedAt: time + 1,
    });
    expect(agents.find(agent => agent.id === agentIds[5])).toMatchObject({ state: "done", edgeStatus: "closed" });
    expect(agents.find(agent => agent.id === agentIds[6])).toMatchObject({ state: "aborted", endedAt: time + 100 });
    expect(read(agentIds[1]).metrics.agents).toEqual([]);
  });

  it("recovers child live state from a bounded tail even when the turn start is outside it", () => {
    add(root, start("parent"));
    const tail = row("response_item", { type: "message", content: "x".repeat(64 * 1024) }).repeat(65);
    const path = add(firstChild, start("child", "parent") + tail + context("child") +
      visibleMessage(firstChild, "child", "partial", 5, 1005, 38, "partial_answer") +
      row("response_item", { type: "local_shell_call", call_id: "cmd" }, 200));
    db.prepare("INSERT INTO thread_spawn_edges VALUES (?, ?, ?)").run(root, firstChild, "open");
    expect(read(root).metrics.agents[0]).toMatchObject({
      state: "running", startedAt: null, model: "gpt-6.2-sol", activeTool: { label: "终端命令" },
      latestVisibleMessageRate: { tokensPerSecond: 38, completedAt: time + 1005 },
    });
    appendFileSync(path, event("task_complete", { turn_id: "child", duration_ms: 400 }, 400));
    expect(read(root).metrics.agents[0]).toMatchObject({
      state: "done", endedAt: time + 400, activeTool: null,
    });
  });

  it("keeps the rate absent when a bounded tail has only item or tool events", () => {
    add(root, start("parent"));
    const tail = row("response_item", { type: "message", content: "x".repeat(64 * 1024) }).repeat(65);
    const path = add(firstChild, start("child", "parent") + tail +
      visibleMessage(firstChild, "child", "no-start", 100, 1100, 40));
    db.prepare("INSERT INTO thread_spawn_edges VALUES (?, ?, ?)").run(root, firstChild, "open");
    expect(read(root).metrics.agents[0]).toMatchObject({ state: null, latestVisibleMessageRate: null });
    appendFileSync(path, row("response_item", { type: "function_call", call_id: "tool", turn_id: "child" }, 1200) +
      visibleMessage(firstChild, "child", "after-tool", 1200, 2200, 50));
    expect(read(root).metrics.agents[0]).toMatchObject({ state: "running", latestVisibleMessageRate: null });
    appendFileSync(path, context("child") + visibleMessage(firstChild, "child", "after-context", 2300, 3300, 60));
    expect(read(root).metrics.agents[0]).toMatchObject({
      state: "running", latestVisibleMessageRate: { tokensPerSecond: 60, completedAt: time + 3300 },
    });
  });

  it("uses a bounded cache for complete appended rows and rejects symlinks or a mismatched rollout", () => {
    const path = add(root, start("one") + context("one") + usage(tokens(10, 6, 2)));
    const alias = join(sessions, "alias.jsonl");
    symlinkSync(path, alias);
    add(firstChild, null, alias);
    add(secondChild, null, path);
    expect(read(firstChild).status).toBe("unavailable");
    expect(read(secondChild).status).toBe("unavailable");
    expect(read(root).metrics.totalTokens).toBe(12);
    const update = usage(tokens(20, 16, 3), tokens(10, 10, 1));
    appendFileSync(path, update.slice(0, -1));
    expect(read(root).metrics.totalTokens).toBe(12);
    appendFileSync(path, "\n");
    expect(read(root).metrics.totalTokens).toBe(23);
    writeFileSync(path, row("session_meta", { id: firstChild }) + usage(tokens(999, 1, 1)));
    expect(read(root)).toMatchObject({ status: "unavailable", metrics: { totalTokens: null } });
  });
});
