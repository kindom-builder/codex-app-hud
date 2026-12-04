import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { tokenValues } from "../injector/hud-usage.mjs";

const readLimit = 16 * 1024 * 1024;
const lineLimit = 5 * 1024 * 1024;
const chunkSize = 256 * 1024;
const rememberLimit = 4096;
const zeroUsage = { total: 0, input: 0, cached: 0, output: 0 };
const tokenFields = Object.keys(zeroUsage);
const toolItemTypes = new Set(["CommandExecution", "McpToolCall", "FileChange", "ImageView", "WebSearch", "DynamicToolCall"]);
const startCalls = new Set(["function_call", "custom_tool_call"]);
const endCalls = new Set(["function_call_output", "custom_tool_call_output"]);
const terminalEvents = new Set(["task_complete", "turn_aborted", "task_cancelled"]);
const knownRecord = /"(?:token_count|task_started|task_complete|turn_aborted|task_cancelled|turn_context|function_call|custom_tool_call|function_call_output|custom_tool_call_output|item_completed)"/;

// API standard rates in USD per million tokens. A rollout can show both the
// declared model and the exact request delta; this still estimates API pricing.
const prices = new Map([
  ["gpt-6.2-astra", [8, 0.4, 40]],
  ["gpt-6.2-sol", [2, 0.1, 10]],
  ["gpt-6.1-sol", [2, 0.1, 10]],
]);

export function emptyMetrics() {
  return {
    turns: null, steps: null, totalTokens: null, inputTokens: null, cachedTokens: null, outputTokens: null,
    contextPct: null, cacheHitPct: null, costUsd: null, averageTps: null, peakTps: null, latestTps: null,
    trend: [], turnMs: null, modelMs: null, toolMs: null, ttftMs: null, partial: false,
  };
}

const milliseconds = value => Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER ? value : null;
const eventId = value => typeof value === "string" && value.length > 0 && value.length <= 128 ? value : null;
const percentage = (value, limit) => Number.isFinite(value) && Number.isFinite(limit) && limit > 0
  ? Math.min(100, 100 * value / limit) : null;
const add = (sum, value) => (sum ?? 0) + value;

export function contextUsage(info, latest = tokenValues(info?.last_token_usage)) {
  const contextUsed = latest?.total ?? null;
  const window = info?.model_context_window;
  const contextWindow = Number.isFinite(window) && window > 0 ? window : null;
  return { contextUsed, contextWindow, contextPct: percentage(contextUsed, contextWindow) };
}

function requestPrice(model, change, latest) {
  const rates = prices.get(model);
  if (!rates || !latest || !tokenFields.every(key => change[key] !== undefined && latest[key] === change[key])) return null;
  const { input, cached, output } = change;
  if (cached > input) return null;
  const [inputRate, cacheRate, outputRate] = rates;
  const longContext = model.startsWith("gpt-6.2-") && input > 272000;
  const inputCost = (input - cached) * inputRate + cached * cacheRate;
  const outputCost = output * outputRate;
  return (longContext ? inputCost * 2 + outputCost * 1.5 : inputCost + outputCost) / 1e6;
}

export function unionDuration(intervals) {
  if (!intervals.length) return null;
  intervals.sort(([left], [right]) => left - right);
  let [start, end] = intervals[0];
  let total = 0;
  for (const [nextStart, nextEnd] of intervals.slice(1)) {
    if (nextStart > end) {
      total += end - start;
      start = nextStart;
    }
    end = Math.max(end, nextEnd);
  }
  return total + end - start;
}

class Statistics {
  metrics = emptyMetrics();
  turns = new Map();
  usage = null;
  active = null;
  costKnown = true;
  outputSum = 0;
  durationSum = 0;
  firstTokenSum = 0;
  firstTokenCount = 0;

  constructor(partial) {
    if (partial) this.markPartial();
  }

  markPartial() {
    this.metrics.partial = true;
    this.costKnown = false;
    this.metrics.costUsd = null;
  }

  recordUsage(payload) {
    const info = payload.info;
    const latest = tokenValues(info?.last_token_usage);
    const { contextPct } = contextUsage(info, latest);
    if (contextPct !== null) this.metrics.contextPct = contextPct;
    const current = tokenValues(info?.total_token_usage);
    if (!current) return;

    const before = this.usage ?? (this.metrics.partial ? null : zeroUsage);
    this.usage = current;
    if (!before) return;
    const change = {};
    for (const key of tokenFields) {
      if (current[key] === undefined || before[key] === undefined) continue;
      change[key] = current[key] - before[key];
    }
    if (Object.values(change).some(value => value < 0)) {
      this.markPartial();
      if (this.active) this.active.baselineOutput = null;
      return;
    }
    if (change.total === 0) return;
    if (change.total === undefined) {
      if (this.active && current.output !== undefined) this.active.lastOutput = current.output;
      this.costKnown = false;
      this.metrics.costUsd = null;
      return;
    }

    this.metrics.steps = add(this.metrics.steps, 1);
    if (this.active) this.active.lastOutput = current.output ?? null;
    if (!this.costKnown) return;
    const model = info?.model ?? payload.model ?? this.active?.model;
    const price = requestPrice(model, change, latest);
    if (price === null) {
      this.costKnown = false;
      this.metrics.costUsd = null;
    } else {
      this.metrics.costUsd = add(this.metrics.costUsd, price);
    }
  }

  countTurn(id, ended) {
    if (!this.turns.has(id)) {
      this.metrics.turns = add(this.metrics.turns, 1);
      if (this.turns.size >= rememberLimit) this.turns.delete(this.turns.keys().next().value);
    }
    this.turns.set(id, ended);
  }

  startTurn(id, time) {
    if (this.turns.has(id)) return;
    if (this.active) this.markPartial();
    this.countTurn(id, false);
    this.active = {
      id, time, model: null, baselineOutput: this.usage?.output ?? (this.usage || this.metrics.partial ? null : 0),
      lastOutput: null, calls: new Map(), spans: [],
    };
  }

  finishTurn(id, time, payload) {
    if (this.turns.get(id) === true) return;
    this.countTurn(id, true);
    const turn = this.active?.id === id ? this.active : null;
    if (!turn) this.markPartial();
    const elapsed = milliseconds(payload.duration_ms) ?? milliseconds(time - (turn?.time ?? NaN));
    const firstToken = milliseconds(payload.time_to_first_token_ms);
    if (elapsed !== null) this.metrics.turnMs = add(this.metrics.turnMs, elapsed);
    if (firstToken !== null && (elapsed === null || firstToken <= elapsed)) {
      this.firstTokenSum += firstToken;
      this.firstTokenCount++;
      this.metrics.ttftMs = this.firstTokenSum / this.firstTokenCount;
    }
    if (!turn) return;
    const toolDuration = unionDuration(turn.spans);
    if (toolDuration !== null) this.metrics.toolMs = add(this.metrics.toolMs, toolDuration);
    this.active = null;

    if (payload.type !== "task_complete" || elapsed === null || elapsed <= 0 ||
        turn.baselineOutput === null || turn.lastOutput === null) return;
    const output = turn.lastOutput - turn.baselineOutput;
    if (output <= 0) return;
    const rate = output * 1000 / elapsed;
    if (!Number.isFinite(rate)) return;
    this.outputSum += output;
    this.durationSum += elapsed;
    this.metrics.averageTps = this.outputSum * 1000 / this.durationSum;
    this.metrics.peakTps = Math.max(rate, this.metrics.peakTps ?? 0);
    this.metrics.latestTps = rate;
    this.metrics.trend.push(rate);
    if (this.metrics.trend.length > 14) this.metrics.trend.shift();
  }

  addToolSpan(start, end) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return;
    if (this.active.spans.length < rememberLimit) this.active.spans.push([start, end]);
    else this.markPartial();
  }

  recordTool(payload, time) {
    const id = eventId(payload.call_id);
    if (!this.active || !id || !Number.isFinite(time)) return;
    const calls = this.active.calls;
    if (startCalls.has(payload.type)) {
      if (calls.size >= rememberLimit) calls.delete(calls.keys().next().value);
      if (!calls.has(id)) calls.set(id, time);
    } else if (endCalls.has(payload.type) && calls.has(id)) {
      this.addToolSpan(calls.get(id), time);
      calls.delete(id);
    }
  }

  record(line) {
    const text = line.toString("utf8");
    if (!knownRecord.test(text)) return;
    let row;
    try { row = JSON.parse(text); }
    catch { this.markPartial(); return; }
    const p = row?.payload;
    if (!p) return;
    const time = typeof row.timestamp === "string" ? Date.parse(row.timestamp) : NaN;
    const knownTurn = eventId(p.turn_id);
    if (row.type === "turn_context") {
      if (this.active && (!knownTurn || knownTurn === this.active.id)) this.active.model = eventId(p.model);
      return;
    }
    if (row.type === "response_item") {
      this.recordTool(p, time);
      return;
    }
    if (row.type !== "event_msg") return;
    const root = eventId(p.root_turn_id);
    if (knownTurn && root && knownTurn !== root) return;

    if (p.type === "token_count") this.recordUsage(p);
    else if (p.type === "task_started") {
      const id = knownTurn ?? (Number.isFinite(time) ? `start:${time}` : null);
      if (id) this.startTurn(id, time);
    } else if (terminalEvents.has(p.type)) {
      const id = knownTurn ?? this.active?.id ?? (Number.isFinite(time) ? `end:${time}` : null);
      if (id) this.finishTurn(id, time, p);
    } else if (p.type === "item_completed" && this.active && (!knownTurn || knownTurn === this.active.id) &&
        toolItemTypes.has(p.item?.type)) {
      this.addToolSpan(milliseconds(p.started_at_ms), milliseconds(p.completed_at_ms));
    }
  }

  snapshot() {
    const { total, input, cached, output } = this.usage ?? {};
    return {
      ...this.metrics, trend: [...this.metrics.trend], totalTokens: total ?? null, inputTokens: input ?? null,
      cachedTokens: cached ?? null, outputTokens: output ?? null, cacheHitPct: percentage(cached, input),
    };
  }
}

const sameFile = (a, b) => a.ino === b.ino && a.dev === b.dev && a.birthtimeMs === b.birthtimeMs;

function readAt(fd, length, offset) {
  const buffer = Buffer.allocUnsafe(length);
  const size = readSync(fd, buffer, 0, length, offset);
  return buffer.subarray(0, size);
}

export class RolloutStatistics {
  offset = 0;
  anchor = null;
  pending = [];
  pendingBytes = 0;
  skipping = false;
  file = null;
  constructor(path, { createStats = partial => new Statistics(partial), maxReadBytes = readLimit } = {}) {
    this.path = path;
    this.createStats = createStats;
    this.maxReadBytes = maxReadBytes;
  }

  read() {
    const fd = openSync(this.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const file = fstatSync(fd);
      const target = lstatSync(this.path);
      if (!file.isFile() || !target.isFile() || !sameFile(file, target) || realpathSync(this.path) !== this.path) {
        throw new Error("Invalid session rollout");
      }
      const sameIdentity = this.file && sameFile(this.file, file);
      if (sameIdentity && file.size === this.offset && file.mtimeMs === this.file.mtimeMs && file.ctimeMs === this.file.ctimeMs) {
        return this.stats.snapshot();
      }
      const sameHistory = sameIdentity && file.size >= this.offset &&
        this.readAnchor(fd) === this.anchor;
      if (!sameHistory || file.size - this.offset > this.maxReadBytes) {
        this.offset = Math.max(0, file.size - this.maxReadBytes);
        this.pending = [];
        this.pendingBytes = 0;
        this.skipping = this.offset > 0;
        this.stats = this.createStats(this.skipping);
      }
      while (this.offset < file.size) {
        const chunk = readAt(fd, Math.min(chunkSize, file.size - this.offset), this.offset);
        if (!chunk.length) throw new Error("Session rollout changed while reading");
        this.offset += chunk.length;
        this.feed(chunk);
      }
      this.anchor = this.readAnchor(fd);
      this.file = file;
      return this.stats.snapshot();
    } finally {
      closeSync(fd);
    }
  }

  readAnchor(fd) {
    const length = Math.min(64, this.offset);
    return createHash("sha256").update(readAt(fd, length, this.offset - length)).digest("hex");
  }

  feed(chunk) {
    let from = 0;
    while (from < chunk.length) {
      const newline = chunk.indexOf(10, from);
      const end = newline === -1 ? chunk.length : newline;
      const piece = chunk.subarray(from, end);
      if (!this.skipping) {
        this.pendingBytes += piece.length;
        if (this.pendingBytes > lineLimit) {
          this.stats.markPartial();
          this.pending = [];
          this.pendingBytes = 0;
          this.skipping = true;
        } else if (newline === -1) {
          this.pending.push(piece);
          if (this.pending.length >= 128) this.pending = [Buffer.concat(this.pending, this.pendingBytes)];
        } else if (this.pending.length) {
          this.pending.push(piece);
          this.stats.record(Buffer.concat(this.pending, this.pendingBytes));
        } else {
          this.stats.record(piece);
        }
      }
      if (newline !== -1) {
        this.pending = [];
        this.pendingBytes = 0;
        this.skipping = false;
      }
      from = end + 1;
    }
  }
}
