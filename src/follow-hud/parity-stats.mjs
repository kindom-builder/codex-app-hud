import { homedir } from "node:os";
import { join } from "node:path";
import { rateSample, tokenValues } from "../injector/hud-usage.mjs";
import { contextUsage, RolloutStatistics, unionDuration } from "./rollout-stats.mjs";
import { isCanonicalThreadId, localThreadTree } from "./session-state.mjs";

const cacheLimit = 40;
const recordLimit = 4096;
const childReadBytes = 4 * 1024 * 1024;
const usageFields = ["total", "input", "cached", "output"];
const zeroUsage = Object.fromEntries(usageFields.map(key => [key, 0]));
const turnEnds = new Set(["task_complete", "turn_aborted", "task_cancelled"]);
const visibleMessagePhases = new Set(["commentary", "partial_answer", "final_answer"]);
const liveToolCalls = new Set(["function_call", "custom_tool_call", "local_shell_call", "web_search_call"]);
const toolCalls = new Set([...liveToolCalls, "image_generation_call"]);
const timedToolItems = new Set(["CommandExecution", "McpToolCall", "FileChange", "ImageView", "WebSearch", "DynamicToolCall",
  "CollabAgentToolCall", "Extension", "ImageGeneration"]);
const knownRecord = /"type"\s*:\s*"(?:session_meta|token_usage_record|turn_context|task_started|task_complete|turn_aborted|task_cancelled|token_count|item_completed|(?:function|custom_tool|local_shell|web_search|image_generation)_call(?:_output)?)"/;
const leadingTimestamp = /^\s*\{\s*"timestamp"\s*:\s*"([^"\\]{1,40})"/;

// Published OpenAI API Standard text rates in USD per million tokens.
// https://developers.openai.com/api/docs/pricing
const standardRates = new Map([
  ["gpt-6.2-astra", [8, 0.4, 40]],
  ["gpt-6.2-sol", [2, 0.1, 10]],
  ["gpt-6-astra", [10, 1, 50]],
  ["gpt-6.1-sol", [2, 0.1, 10]],
  ["gpt-6.1-terra", [1, 0.05, 5]],
  ["gpt-6-luna", [0.1, 0.01, 0.5]],
  ["gpt-6-sol", [2, 0.2, 10]],
  ["gpt-5.6", [5, 0.5, 30]],
  ["gpt-5.6-sol", [5, 0.5, 30]],
  ["gpt-5.6-terra", [2, 0.2, 12]],
  ["gpt-5.6-luna", [0.2, 0.02, 1.2]],
  ["gpt-5.5", [5, 0.5, 30]],
  ["gpt-5.5-2026-04-23", [5, 0.5, 30]],
]);

const finiteCount = value => Number.isSafeInteger(value) && value >= 0;
const eventId = value => typeof value === "string" && value.length > 0 && value.length <= 128 ? value : null;
const cacheHit = (cached, input) => finiteCount(cached) && input > 0 && cached <= input
  ? Math.round(cached * 1000 / input) / 10 : null;
const validCount = value => finiteCount(value) ? value : null;
const clean = (value, max = 40) => typeof value === "string"
  ? value.replace(/[\p{Cc}\p{Bidi_Control}]/gu, "").trim().match(max === 24 ? /^.{1,24}/su : /^.{1,40}/su)?.[0] ?? null
  : null;

function timestamp(value) {
  const ms = typeof value === "string" ? Date.parse(value)
    : Number.isFinite(value) && value < 1e12 ? value * 1000 : value;
  return Number.isFinite(ms) && ms >= 0 && ms <= 8.64e15 ? ms : null;
}

function toolLabel(name, namespace) {
  if (name === "apply_patch") return "修改文件";
  if (/^web_search(?:_|$)/.test(name)) return "网页搜索";
  if (/^(?:spawn_agent|collab)(?:_|$)/.test(name)) return "派生子智能体";
  if (name === "view_image") return "查看图片";
  if (/^(?:shell|exec|local_shell)(?:_|$)/.test(name) || name === "run_command") return "终端命令";
  const mcp = /^(?:mcp__|mcp[.:/])([^.:/]+?)(?:__|[.:/]|$)/.exec(name) ??
    /^(?:mcp__|mcp[.:/])([^.:/]+?)(?:__|[.:/]|$)/.exec(namespace ?? "");
  return mcp ? clean(`MCP · ${mcp[1]}`) : clean(name, 24);
}

function quotaLabel(minutes) {
  if (minutes === 10080) return "每周";
  if (minutes % 1440 === 0) return `${minutes / 1440} 天`;
  if (minutes % 60 === 0) return `${minutes / 60} 小时`;
  return clean(`${minutes} 分钟`);
}

function resourcesFor(payload, at) {
  const quota = Object.entries({ primary: 300, secondary: 10080 }).flatMap(([key, fallback]) => {
    const limit = payload.rate_limits?.[key];
    const minutes = Number.isFinite(limit?.window_minutes) && limit.window_minutes > 0 ? limit.window_minutes : fallback;
    // Sample one slot at a time so a missing primary cannot shift the secondary into its place.
    const sample = rateSample({ rate_limits: { [key]: { ...limit, window_minutes: minutes } } }, at)?.limits[0];
    return sample && sample.pct >= 0 ? [{
      key, label: quotaLabel(sample.winMin), usedPct: sample.pct, resetsAt: timestamp(sample.resetsAt),
    }] : [];
  });
  return { ...contextUsage(payload.info), quota };
}

function emptyLive() {
  return {
    state: null, turnStartedAt: null, lastTurnEndedAt: null, lastTurnMs: null,
    activeTool: null, model: null, effort: null, lastEventAt: null, latestVisibleMessageRate: null,
  };
}

function emptyMetrics() {
  return {
    turns: null, steps: null, totalTokens: null, inputTokens: null, cachedTokens: null, outputTokens: null,
    reasoningTokens: null, cacheHitPct: null, costUsd: null, averageTps: null, peakTps: null, latestTps: null,
    requests: null, errors: null, toolCalls: null, modelMs: null, toolMs: null, ttftMs: null,
    trend: [], trendAverageTps: null, subagents: null,
    live: null, resources: { ...contextUsage(), quota: [] }, agents: [],
  };
}

function priceForUsage(model, current, before, last) {
  const rates = standardRates.get(model);
  if (!rates || !last || (last.cache_write_input_tokens ?? 0) !== 0) return null;
  const change = tokenValues(last);
  if (!change || !usageFields.every(key => finiteCount(change[key]) && current[key] - before[key] === change[key])) return null;
  const { total, input, cached, output } = change;
  if (cached > input || input + output !== total) return null;
  // GPT-5.5 applies its long-context surcharge to the full session.
  if (input > 272000 && model.startsWith("gpt-5.5")) return null;
  const [inputRate, cacheRate, outputRate] = rates;
  const inputPrice = (input - cached) * inputRate + cached * cacheRate;
  const outputPrice = output * outputRate;
  return (input > 272000 ? inputPrice * 2 + outputPrice * 1.5 : inputPrice + outputPrice) / 1e6;
}

class SessionStatistics {
  usage = null;
  hasResponseUsage = false;
  cost = 0;
  partial = false;
  rootTurns = new Set();
  turn = null;
  sawTurn = false;
  callIds = new Set();
  nativeSpans = new Map();
  live = emptyLive();
  liveTurnId = null;
  liveTurnAnchored = false;
  liveTurnIds = new Set();
  visibleMessageIds = new Set();
  openTools = new Map();
  resources = null;

  constructor(threadId, partial) {
    this.threadId = threadId;
    this.boundedTail = partial;
    if (partial) this.markPartial();
  }

  markPartial() {
    this.partial = true;
    this.cost = null;
  }

  recordUsage(total, last, model, response = false) {
    const current = tokenValues(total);
    if (!current) return;
    if (response) this.hasResponseUsage = true;
    else if (this.hasResponseUsage) return;
    const before = this.usage ?? zeroUsage;
    if (usageFields.every(key => current[key] === before[key])) {
      this.usage = { ...this.usage, ...current };
      return;
    }
    this.usage = current;
    if (this.cost !== null) {
      const next = priceForUsage(model, current, before, last);
      this.cost = next === null ? null : this.cost + next;
    }
  }

  recordCall(payload) {
    if (!toolCalls.has(payload.type)) return;
    const id = eventId(payload.call_id ?? payload.id);
    const turn = eventId(payload.internal_chat_message_metadata_passthrough?.turn_id) ?? this.turn?.id;
    if (!id || !turn) return;
    const key = `${turn}\0${id}`;
    if (this.callIds.size >= recordLimit && !this.callIds.has(key)) this.markPartial();
    else this.callIds.add(key);
  }

  recordToolItem(payload) {
    const turn = eventId(payload.turn_id) ?? this.turn?.id;
    const id = eventId(payload.item?.id);
    if (!turn || !id || !timedToolItems.has(payload.item?.type)) return;
    if (payload.item.type === "CommandExecution" && ["userShell", "UserShell"].includes(payload.item.source)) return;
    const { started_at_ms: start, completed_at_ms: end } = payload;
    if (!finiteCount(start) || !finiteCount(end) || end < start) return;
    const key = `${turn}\0${id}`;
    if (this.nativeSpans.size >= recordLimit && !this.nativeSpans.has(key)) this.markPartial();
    else this.nativeSpans.set(key, [start, end]);
  }

  recordVisibleMessage(payload, at) {
    if (this.live.state !== "running" || !this.liveTurnAnchored || payload.thread_id !== this.threadId ||
        payload.turn_id !== this.liveTurnId || payload.item?.type !== "AgentMessage" ||
        !visibleMessagePhases.has(payload.item.phase)) return;
    const id = eventId(payload.item.id);
    if (!id || this.visibleMessageIds.has(id) || this.visibleMessageIds.size >= recordLimit) return;

    const { content_token_count: count, started_at_ms: start, completed_at_ms: end } = payload;
    if (!finiteCount(count) || count === 0 || !finiteCount(start) || !finiteCount(end) || end - start < 500 ||
        (this.live.turnStartedAt !== null && start < this.live.turnStartedAt) || at === null || end > at) return;

    // Remember earlier completions too, so replaying an ID with new timing cannot replace the latest sample.
    this.visibleMessageIds.add(id);
    if (end <= (this.live.latestVisibleMessageRate?.completedAt ?? -1)) return;
    this.live.latestVisibleMessageRate = { tokensPerSecond: count * 1000 / (end - start), completedAt: end };
  }

  rememberLiveTurn(id) {
    if (this.liveTurnIds.size < recordLimit) this.liveTurnIds.add(id);
    return this.liveTurnIds.has(id);
  }

  beginLiveTurn(id, startedAt, anchored = false) {
    if (this.liveTurnId === id) {
      if (this.live.state === "running") {
        this.live.turnStartedAt ??= startedAt;
        this.liveTurnAnchored ||= anchored && this.liveTurnIds.has(id);
      }
      return;
    }
    const tracked = this.rememberLiveTurn(id);
    this.liveTurnId = id;
    this.liveTurnAnchored = anchored && tracked;
    this.live.state = "running";
    this.live.turnStartedAt = startedAt;
    this.live.model = null;
    this.live.effort = null;
    this.live.latestVisibleMessageRate = null;
    this.visibleMessageIds.clear();
    this.openTools.clear();
  }

  endLiveTurn(id, payload, at) {
    if (this.liveTurnId !== null && this.liveTurnId !== id) return;
    if (this.live.state === "aborted" && payload.type === "task_complete") return;
    const ended = timestamp(payload.completed_at) ?? at;
    const started = timestamp(payload.started_at) ?? this.live.turnStartedAt;
    this.rememberLiveTurn(id);
    this.liveTurnId = id;
    this.liveTurnAnchored = false;
    this.live.state = payload.type === "task_complete" ? "idle" : "aborted";
    if (this.live.state === "aborted") this.live.latestVisibleMessageRate = null;
    this.live.turnStartedAt ??= started;
    this.live.lastTurnEndedAt = ended;
    this.live.lastTurnMs = validCount(payload.duration_ms) ??
      (ended !== null && started !== null && ended >= started ? ended - started : null);
    this.visibleMessageIds.clear();
    this.openTools.clear();
  }

  closeTool(id, itemId) {
    if (!id && !itemId) return;
    if (id && this.openTools.delete(id)) return;
    for (const [key, tool] of this.openTools) {
      if ((id && tool.itemId === id) || (itemId && (key === itemId || tool.itemId === itemId))) {
        this.openTools.delete(key);
        break;
      }
    }
  }

  recordLiveTool(payload, at) {
    if (typeof payload.type !== "string") return;
    const turn = eventId(payload.internal_chat_message_metadata_passthrough?.turn_id ?? payload.turn_id);
    const callId = eventId(payload.call_id);
    const itemId = eventId(payload.id);
    if (liveToolCalls.has(payload.type) && this.partial && this.liveTurnId === null && turn) {
      this.beginLiveTurn(turn, null);
    }
    if (this.live.state !== "running" || (turn !== null && turn !== this.liveTurnId)) return;

    if (payload.type.endsWith("_output") && liveToolCalls.has(payload.type.slice(0, -7))) {
      this.closeTool(callId, itemId);
    } else if (liveToolCalls.has(payload.type)) {
      const key = callId ?? itemId;
      if (!key || this.openTools.has(key)) return;
      const name = clean(payload.name) ?? payload.type;
      if (this.openTools.size >= recordLimit) this.openTools.delete(this.openTools.keys().next().value);
      this.openTools.set(key, { itemId, view: { name, label: toolLabel(name, clean(payload.namespace)), startedAt: at } });
    }
  }

  recordEventTime(at) {
    if (at !== null && (this.live.lastEventAt === null || at > this.live.lastEventAt)) this.live.lastEventAt = at;
  }

  record(line) {
    const text = line.toString("utf8");
    if (!knownRecord.test(text)) {
      // Other records can show that the rollout is still active. Read only the timestamp prefix.
      this.recordEventTime(timestamp(leadingTimestamp.exec(text)?.[1]));
      return;
    }
    let row;
    try { row = JSON.parse(text); }
    catch { this.markPartial(); return; }
    const p = row?.payload;
    if (!p) return;
    if (row.type === "session_meta" && eventId(p.id) && p.id !== this.threadId) {
      throw new Error("Rollout belongs to a different thread");
    }
    if (p.thread_id != null && p.thread_id !== this.threadId) return;
    const at = timestamp(row.timestamp);
    this.recordEventTime(at);

    const turn = eventId(p.turn_id);
    if (row.type === "turn_context") {
      if (turn && this.turn?.id === turn) this.turn.model = eventId(p.model);
      if (turn && this.partial && this.liveTurnId === null) this.beginLiveTurn(turn, null);
      if (turn && this.liveTurnId === turn) {
        if (this.boundedTail && this.live.state === "running" && this.liveTurnIds.has(turn)) this.liveTurnAnchored = true;
        this.live.model = clean(p.model);
        this.live.effort = clean(p.effort);
      }
    } else if (row.type === "token_usage_record" && p.thread_id === this.threadId && eventId(p.response_id)) {
      this.recordUsage(p.thread_token_usage, p.usage, this.turn?.id === turn ? this.turn.model : null, true);
    } else if (row.type === "response_item") {
      this.recordCall(p);
      this.recordLiveTool(p, at);
    } else if (row.type === "event_msg") {
      if (turn && (p.type === "task_started" || turnEnds.has(p.type))) {
        const starting = p.type === "task_started";
        const active = turn === this.liveTurnId && this.live.state === "running";
        // A stale start would also replace the turn used to attribute usage and pricing.
        if (starting && !active && (turn === this.liveTurnId || this.liveTurnIds.has(turn))) return;
        this.sawTurn = true;
        if (p.root_turn_id == null || p.root_turn_id === turn) {
          if (this.rootTurns.size >= recordLimit) this.markPartial();
          else this.rootTurns.add(turn);
        }
        if (starting) {
          if (this.turn?.id !== turn) this.turn = { id: turn, model: null };
          // A nested turn in this rollout should not replace its still-running root turn.
          const nested = this.live.state === "running" && p.root_turn_id === this.liveTurnId && turn !== this.liveTurnId;
          if (nested) this.rememberLiveTurn(turn);
          else this.beginLiveTurn(turn, timestamp(p.started_at) ?? at, true);
        } else {
          if (this.turn?.id === turn) this.turn = null;
          this.endLiveTurn(turn, p, at);
        }
      } else if (p.type === "token_count" && (turn === null || this.turn?.id === turn)) {
        this.recordUsage(p.info?.total_token_usage, p.info?.last_token_usage, p.info?.model ?? p.model ?? this.turn?.model);
        this.resources = resourcesFor(p, row.timestamp);
      } else if (p.type === "item_completed") {
        this.recordToolItem(p);
        this.recordVisibleMessage(p, at);
        if (this.live.state === "running" && (turn === null || turn === this.liveTurnId)) {
          this.closeTool(eventId(p.call_id ?? p.item?.call_id), eventId(p.item?.id));
        }
      }
    }
  }

  snapshot() {
    const { total, input, cached, output, reasoning } = this.usage ?? {};
    const hasInputBreakdown = finiteCount(input) && finiteCount(cached) && cached <= input;
    const empty = emptyMetrics();
    return {
      ...empty,
      turns: !this.partial && this.rootTurns.size > 0 ? this.rootTurns.size : null,
      totalTokens: total ?? null,
      inputTokens: hasInputBreakdown ? input - cached : null,
      cachedTokens: finiteCount(cached) && (!finiteCount(input) || hasInputBreakdown) ? cached : null,
      outputTokens: output ?? null,
      reasoningTokens: finiteCount(reasoning) && (!finiteCount(output) || reasoning <= output) ? reasoning : null,
      cacheHitPct: cacheHit(cached, input),
      costUsd: this.usage ? this.cost : null,
      toolCalls: !this.partial && (this.sawTurn || this.callIds.size > 0) ? this.callIds.size : null,
      toolMs: !this.partial ? unionDuration([...this.nativeSpans.values()]) : null,
      live: this.live.state ? { ...this.live, activeTool: [...this.openTools.values()].at(-1)?.view ?? null } : null,
      resources: this.resources ?? empty.resources,
    };
  }
}

function totalOf(snapshots, field) {
  let total = 0;
  for (const snapshot of snapshots) {
    const value = snapshot?.[field];
    if (!Number.isFinite(value)) return null;
    total += value;
  }
  return Number.isFinite(total) && total <= Number.MAX_SAFE_INTEGER ? total : null;
}

function summarizeChildren(parent, children) {
  if (!children.length) return null;
  const totalTokens = totalOf(children, "totalTokens");
  const input = totalOf(children, "inputTokens");
  const cached = totalOf(children, "cachedTokens");
  return {
    count: children.length,
    totalTokens,
    combinedTokens: totalOf([parent, ...children], "totalTokens"),
    requests: totalOf(children, "requests"),
    toolCalls: totalOf(children, "toolCalls"),
    cacheHitPct: input === null || cached === null ? null : cacheHit(cached, input + cached),
    costUsd: totalOf(children, "costUsd"),
    combinedCostUsd: totalOf([parent, ...children], "costUsd"),
  };
}

function agentView(child, metrics) {
  const live = metrics?.live;
  const edgeStatus = clean(child.edgeStatus);
  const state = live?.state === "idle" || (!live && edgeStatus === "closed") ? "done" : live?.state ?? null;
  return {
    id: child.id,
    nickname: clean(child.agent_nickname),
    role: clean(child.agent_role),
    model: live?.model ?? clean(child.model),
    effort: live?.effort ?? clean(child.reasoning_effort),
    depth: child.depth,
    edgeStatus,
    state,
    startedAt: live?.turnStartedAt ?? null,
    endedAt: state === "running" ? null : live?.lastTurnEndedAt ?? null,
    activeTool: live?.activeTool ?? null,
    latestVisibleMessageRate: live?.latestVisibleMessageRate ?? null,
    totalTokens: metrics?.totalTokens ?? validCount(child.tokens_used),
    updatedAt: validCount(child.updated_at_ms) ?? timestamp(child.updated_at) ?? live?.lastEventAt ?? null,
  };
}

export function createParityStats({ home = process.env.CODEX_HOME || join(homedir(), ".codex") } = {}) {
  const files = new Map();

  function read({ id, path }, child = false) {
    const cached = files.get(id);
    files.delete(id);
    if (!path) return null;
    const reader = cached?.path === path && cached.child === child ? cached.reader : new RolloutStatistics(path, {
      createStats: partial => new SessionStatistics(id, partial),
      maxReadBytes: child ? childReadBytes : undefined,
    });
    try {
      const snapshot = reader.read();
      files.set(id, { path, child, reader });
      if (files.size > cacheLimit) files.delete(files.keys().next().value);
      return snapshot;
    } catch {
      return null;
    }
  }

  return threadId => {
    if (threadId == null || threadId === "") return { status: "empty", metrics: emptyMetrics() };
    if (!isCanonicalThreadId(threadId)) return { status: "unavailable", metrics: emptyMetrics() };
    let tree;
    try { tree = localThreadTree(home, threadId); }
    catch { return { status: "unavailable", metrics: emptyMetrics() }; }
    const metrics = tree ? read(tree.parent) : null;
    if (!metrics) return { status: "unavailable", metrics: emptyMetrics() };

    if (tree.descendants?.length) {
      const paths = new Set([tree.parent.path]);
      const children = tree.descendants.map(child => {
        if (paths.has(child.path)) return null;
        paths.add(child.path);
        return read(child, true);
      });
      metrics.subagents = summarizeChildren(metrics, children);
      metrics.agents = tree.descendants.map((child, index) => agentView(child, children[index]));
    }
    const { resources } = metrics;
    const hasData = metrics.live || metrics.subagents || resources.contextUsed !== null || resources.contextWindow !== null ||
      resources.quota.length || Object.values(metrics).some(value => typeof value === "number");
    return { status: hasData ? "ready" : "empty", metrics };
  };
}
