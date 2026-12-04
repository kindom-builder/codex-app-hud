// Renderer payload. The daemon supplies only the current page's sanitized view.
const version = 7;
const existing = window.__codexParityHud;
if (existing?.version === version) return existing.update(view);
existing?.dispose?.();

const bodySelector = "[data-composer-body][data-composer-layout]";
const footerSelector = "[data-composer-footer-responsive][data-composer-rows]";
const trailingSelector = "[data-composer-trailing-controls]";
const previewToggleSelector = '[data-app-shell-workspace-layout-toggle="right-panel"]';
const nativeContextSelector = '[role="img"][aria-label^="上下文使用情况"], [aria-label^="Context"]';
const blockedSelector = '[hidden], [inert], [aria-hidden="true"]';
const selectedSelector = '[data-app-action-sidebar-thread-id][aria-current="page"]';
const mountSelectors = `${bodySelector}, ${selectedSelector}, ${previewToggleSelector}`;
const missing = "—";
const leaseMs = 12_000;
const formatter = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const exactFormatter = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 20 });
const clockFormatter = new Intl.DateTimeFormat("zh-CN", { timeStyle: "medium", hourCycle: "h23" });
const svgNS = "http://www.w3.org/2000/svg";
const css = `
:host {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  color-scheme: light dark;
  --hud-bg: var(--color-token-dropdown-background, light-dark(#fbf5ef, #29252e));
  --hud-text: var(--color-token-dropdown-foreground, light-dark(#575279, #e7dfec));
  --hud-muted: color-mix(in srgb, var(--hud-text) 62%, var(--hud-bg));
  --hud-border: color-mix(in srgb, var(--hud-text) 25%, var(--hud-bg));
  --hud-divider: color-mix(in srgb, var(--hud-text) 10%, var(--hud-bg));
  --hud-card: color-mix(in srgb, var(--hud-text) 4.5%, var(--hud-bg));
  --hud-accent: color-mix(in srgb, var(--hud-text) 82%, light-dark(#392866, #eee1ff));
  --hud-hover: color-mix(in srgb, var(--hud-accent) 11%, var(--hud-bg));
  --ok: light-dark(#2b8a5e, #5fd39a);
  --warn: light-dark(#b8741a, #f0b357);
  --bad: light-dark(#c4453a, #ff8a7a);
  --idle: var(--hud-muted);
  font-size: 13px;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
}
:host([data-dark]) { color-scheme: dark; }
:host([data-light]) { color-scheme: light; }
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
.trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  block-size: 26px;
  gap: 6px;
  padding: 0 8px 0 6px;
  border: 0;
  border-radius: 13px;
  background: transparent;
  color: var(--hud-text);
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.trigger:hover, .trigger[aria-expanded="true"] {
  background: var(--hud-hover);
}
.trigger svg { flex: 0 0 auto; }
.trigger .context { display: inline-flex; align-items: center; gap: 4px; }
.trigger .gauge, .trigger-agents, .trigger .context-value { color: var(--hud-muted); }
:host([data-compact]) :is(.trigger-label, .trigger-agents) { display: none; }
@media (max-width: 680px) { .trigger-label, .trigger-agents { display: none; } }
.state-dot {
  flex: 0 0 auto;
  inline-size: 8px;
  block-size: 8px;
  border-radius: 50%;
  background: var(--idle);
}
.state-dot.running { background: var(--ok); animation: pulse 2s ease-out infinite; }
.state-dot.aborted { background: var(--warn); }
@keyframes pulse {
  0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--ok) 46%, transparent); }
  80%, 100% { box-shadow: 0 0 0 4px transparent; }
}
@media (prefers-reduced-motion: reduce) { .state-dot.running { animation: none; } }
.ring-track { stroke: var(--hud-divider); }
.ring-value { stroke: var(--metric-color); }
:is(.context, .bar-fill) { --metric-color: color-mix(in srgb, var(--hud-accent) 70%, var(--hud-bg)); }
[data-level="warn"] { --metric-color: var(--warn); }
[data-level="bad"] { --metric-color: var(--bad); }
:where(button, summary, .chart-svg):focus-visible { outline: 2px solid var(--hud-accent); outline-offset: 2px; }
.panel {
  position: fixed;
  inset: auto;
  inline-size: min(340px, calc(100vw - 16px));
  max-block-size: 80vh;
  margin: 0;
  padding: 10px;
  overflow: auto;
  overflow-anchor: none;
  scrollbar-width: thin;
  overscroll-behavior: contain;
  border: 1px solid var(--hud-border);
  border-radius: 12px;
  box-shadow: 0 8px 24px light-dark(rgb(38 29 51 / 15%), rgb(0 0 0 / 34%));
  background: var(--hud-bg);
  color: var(--hud-text);
  font: inherit;
  font-variant-numeric: tabular-nums;
  white-space: normal;
}
.panel-header, .card-head, .state-line, .resource-line, .agent-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.panel-header { margin: 0 2px 8px; }
h2, h3 { margin: 0; }
h2 { font-size: 14px; font-weight: 650; }
h3 { color: var(--hud-muted); font-size: 12px; font-weight: 600; }
.card { padding: 10px 12px; border-radius: 10px; background: var(--hud-card); }
.card + .card { margin-block-start: 8px; }
.card-head { margin-block-end: 7px; }
.status { margin: 8px 2px 0; color: var(--hud-muted); font-size: 11px; }
.meta { color: var(--hud-muted); font-size: 11px; overflow-wrap: anywhere; }
.freshness { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.freshness .state-dot { inline-size: 5px; block-size: 5px; background: var(--ok); }
.state-line, .agent-head { min-height: 18px; }
.state-line strong, .agent-name { font-weight: 600; }
.state-word, .agent-identity { display: flex; align-items: center; gap: 6px; min-width: 0; }
.state-duration, .agent-duration { text-align: end; }
.main-card .meta { margin-block-start: 4px; }
.message-rate { display: flex; flex-wrap: wrap; column-gap: 5px; }
.message-rate-value { color: var(--hud-text); font-variant-numeric: tabular-nums; white-space: nowrap; }
.activity, .agent-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 3px 5px; }
.chip {
  display: inline-block;
  max-inline-size: 100%;
  padding: 1px 7px;
  border-radius: 6px;
  background: var(--hud-hover);
  color: var(--hud-text);
  font-size: 11px;
  overflow-wrap: anywhere;
}
.agent-chip, .role-chip { color: var(--hud-muted); }
.role-chip { max-inline-size: 48%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.resource + .resource { margin-block-start: 8px; }
.resource-label { flex: 0 0 auto; color: var(--hud-muted); }
.resource-value { min-inline-size: 0; text-align: end; overflow-wrap: anywhere; }
.bar-track { height: 5px; margin-block-start: 4px; border-radius: 3px; background: var(--hud-divider); overflow: hidden; }
.bar-fill { display: block; height: 100%; border-radius: inherit; background: var(--metric-color); }
.agent { padding-inline-start: min(var(--agent-indent), 38%); }
.agent + .agent { margin-block-start: 7px; }
.agent-duration { flex: 0 0 auto; }
.agent-identity { flex: 1 1 auto; }
.agent-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.agent-meta { flex-wrap: nowrap; padding-inline-start: 14px; margin-block-start: 2px; }
.agent .message-rate { padding-inline-start: 14px; margin-block-start: 2px; }
.agent-meta-primary { display: flex; align-items: center; gap: 5px; min-inline-size: 0; max-inline-size: 100%; flex: none; }
.agent-meta .chip { min-inline-size: 0; }
.agent-model { min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.agent-tokens { flex: none; white-space: nowrap; }
.stat-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 5px; margin: 0; }
.stat-grid.rates { grid-template-columns: repeat(3, minmax(0, 1fr)); margin-block-start: 5px; }
.stat { padding: 5px 7px; border-radius: 6px; background: var(--hud-bg); }
.stat dt { font-size: 11px; }
.stat dd { text-align: start; font-size: 15px; font-weight: 600; }
.rates .stat { padding-inline: 4px; }
.rates dd { display: flex; align-items: baseline; gap: 3px; white-space: nowrap; }
.stat-speed { min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; }
.stat-unit { flex: none; color: var(--hud-muted); font-size: 11px; font-weight: 400; }
@media (max-width: 360px) {
  .stat-grid.rates { gap: 3px; margin-inline: -3px; }
  .rates .stat { padding-inline: 2px; }
  .rates dd { gap: 2px; }
}
.unavailable { opacity: .45; }
.rows { margin: 0; }
.row { display: grid; grid-template-columns: minmax(0, 1fr) fit-content(62%); gap: 8px; padding: 2px 0; }
dt, dd { min-inline-size: 0; overflow-wrap: anywhere; }
dt { color: var(--hud-muted); }
dd { margin: 0; text-align: end; }
summary {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 3px 0 1px;
  padding: 4px 0;
  border-radius: 5px;
  color: var(--hud-accent);
  font-weight: 600;
  cursor: pointer;
}
summary::-webkit-details-marker { display: none; }
summary:hover::before {
  content: "";
  position: absolute;
  z-index: -1;
  inset: 0;
  margin-inline: -5px;
  border-radius: 5px;
  background: var(--hud-hover);
}
summary { isolation: isolate; }
summary::after {
  content: "";
  flex: none;
  inline-size: 6px;
  block-size: 6px;
  margin-inline-end: 2px;
  border-inline-end: 1.5px solid currentColor;
  border-block-end: 1.5px solid currentColor;
  transform: rotate(-45deg);
}
details[open] > summary::after { transform: translateY(-1px) rotate(45deg); }
.count { margin-inline-start: 6px; padding: 1px 6px; border-radius: 9px; background: var(--hud-hover); color: var(--hud-accent); }
.timing, .totals { margin-block-start: 10px; border-block-start: 1px solid var(--hud-divider); padding-block-start: 8px; }
.totals > h3 { margin-block-end: 7px; }
.chart { margin: 6px 0 5px; padding: 5px 7px 3px; background: var(--hud-bg); border-radius: 7px; }
.chart-head { display: flex; align-items: baseline; justify-content: space-between; gap: 6px; font-size: 11px; }
.chart-meta { min-width: 0; overflow: hidden; color: var(--hud-muted); text-overflow: ellipsis; white-space: nowrap; }
.chart-readout { flex: 0 1 auto; color: var(--hud-accent); }
.chart-svg { display: block; inline-size: 100%; block-size: 47px; cursor: crosshair; }
.average { stroke: var(--hud-muted); opacity: .65; stroke-dasharray: 4 3; }
.line { fill: none; stroke: var(--hud-accent); stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.crosshair { stroke: var(--hud-muted); stroke-dasharray: 2 2; }
.dot { fill: var(--hud-bg); stroke: var(--hud-accent); stroke-width: 2; }
`;

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content != null) node.textContent = content;
  return node;
}

function svg(tag, attributes) {
  const node = document.createElementNS(svgNS, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  return node;
}

const isMetric = value => Number.isFinite(value) && value >= 0;
const isPositive = value => isMetric(value) && value > 0;
const number = value => isMetric(value) ? formatter.format(value) : missing;
const rate = value => isMetric(value) ? `${number(value)} tok/s` : missing;
const percent = value => isMetric(value) ? `${number(value)}%` : missing;
const money = value => `$${value.toFixed(value > 0 && value < 0.01 ? 4 : 2)}`;
const pair = (left, right) => `${number(left)} / ${number(right)}`;

function tokens(value, suffix = "") {
  if (!isMetric(value)) return missing;
  if (value < 1000) return number(value) + suffix;
  const compact = value >= 1e9 ? `${(value / 1e9).toFixed(2)}B`
    : value >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : `${(value / 1000).toFixed(1)}k`;
  return { text: compact + suffix, title: exactFormatter.format(value) + suffix };
}

function duration(ms) {
  if (!isMetric(ms)) return missing;
  const seconds = Math.round(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  const remainder = seconds % 60;
  if (hours) return `${hours}小时${minutes}分${remainder}秒`;
  return minutes ? `${minutes}分${remainder}秒` : `${remainder}秒`;
}

function latency(ms) {
  if (!isMetric(ms)) return missing;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return ms < 10_000 ? `${number(ms / 1000)}秒` : duration(ms);
}

function reasoning(metrics) {
  const { reasoningTokens, outputTokens } = metrics;
  if (!(isPositive(reasoningTokens) && isPositive(outputTokens))) return tokens(reasoningTokens);
  return tokens(reasoningTokens, ` (${Math.min(100, Math.round(reasoningTokens / outputTokens * 100))}%)`);
}

function rows(entries) {
  const list = element("dl", "rows");
  for (const [label, value, description] of entries) {
    const row = element("div", "row");
    const term = element("dt", null, label);
    if (description) term.title = description;
    const definition = element("dd", null, value.text ?? value);
    if (value.title) definition.title = value.title;
    row.append(term, definition);
    list.append(row);
  }
  return list;
}

function timeLabel(ts) {
  if (!(Number.isFinite(ts) || typeof ts === "string")) return "";
  const time = new Date(ts);
  return Number.isFinite(time.getTime()) ? clockFormatter.format(time) : "";
}

function trendChart(metrics) {
  if (!Array.isArray(metrics.trend)) return null;
  const auxiliary = new Set(["checkpoint", "compaction"]);
  const series = metrics.trend.map((sample, index) => ({
    sample,
    ordinal: index + 1,
    durationMs: isPositive(sample?.tpsDurationMs) ? sample.tpsDurationMs : sample?.durationMs,
  }))
    .filter(({ sample }) => isPositive(sample?.tps) && !auxiliary.has(sample.kind) && !auxiliary.has(sample.role))
    .slice(-14);
  if (series.length < 2) return null;

  let mean = series.reduce((sum, { sample }) => sum + sample.tps, 0) / series.length;
  if (series.every(({ sample, durationMs }) => isPositive(sample.outputTokens) && isPositive(durationMs))) {
    const output = series.reduce((sum, { sample }) => sum + sample.outputTokens, 0);
    const ms = series.reduce((sum, { durationMs }) => sum + durationMs, 0);
    mean = 1000 * output / ms;
  }
  const hasMean = isMetric(mean);
  const values = series.map(({ sample }) => sample.tps);
  if (hasMean) values.push(mean);
  const min = Math.min(...values) * 0.72;
  const max = Math.max(...values, 1) * 1.08;
  const y = value => 47 - 40 * (value - min) / Math.max(1, max - min);
  const points = series.map(({ sample, ordinal }, index) => ({
    x: 5 + 234 * index / (series.length - 1), y: y(sample.tps), sample, ordinal,
  }));

  const chart = element("div", "chart");
  const head = element("div", "chart-head");
  const label = element("span", "chart-readout");
  const meta = element("span", "chart-meta");
  head.append(label, meta);
  const graph = svg("svg", { class: "chart-svg", viewBox: "0 0 244 52", preserveAspectRatio: "none",
    role: "img", tabindex: "0", "aria-label": "近期请求吞吐曲线。可用方向键查看各请求。" });
  if (hasMean) {
    const averageY = y(mean);
    graph.append(svg("line", { class: "average", x1: 5, x2: 239, y1: averageY, y2: averageY }));
  }
  let path = `M${points[0].x},${points[0].y}`;
  for (let index = 1; index < points.length; index++) {
    const from = points[index - 1];
    const to = points[index];
    const mid = (from.x + to.x) / 2;
    path += ` C${mid},${from.y} ${mid},${to.y} ${to.x},${to.y}`;
  }
  const line = svg("path", { class: "line", d: path });
  const crosshair = svg("line", { class: "crosshair", y1: 2, y2: 50 });
  const dot = svg("circle", { class: "dot", r: 3 });
  graph.append(line, crosshair, dot);
  chart.append(head, graph);

  let currentIndex = null;
  function highlight(index, announce = false) {
    currentIndex = index;
    const { x, y: pointY, sample, ordinal } = points[index ?? points.length - 1];
    dot.setAttribute("cx", x);
    dot.setAttribute("cy", pointY);
    crosshair.setAttribute("x1", x);
    crosshair.setAttribute("x2", x);
    crosshair.style.display = index == null ? "none" : "";
    label.textContent = index == null ? "近期吞吐趋势" : `#${ordinal} ${rate(sample.tps)}`;
    if (index == null) {
      meta.textContent = `近 ${series.length} 次${hasMean ? ` 均值 ${rate(mean)}` : ""}`;
    } else {
      const model = typeof sample.model === "string" ? sample.model.trim().slice(0, 80) : "";
      meta.textContent = [model, timeLabel(sample.ts)].filter(Boolean).join(" · ") || "单次请求";
    }
    meta.title = meta.textContent;
    if (announce) graph.setAttribute("aria-label", `${label.textContent} ${meta.textContent}`);
  }
  graph.addEventListener("pointermove", event => {
    const rect = graph.getBoundingClientRect();
    if (!rect.width) return;
    const x = (event.clientX - rect.left) / rect.width * 244;
    const index = Math.max(0, Math.min(points.length - 1, Math.round((x - 5) / 234 * (points.length - 1))));
    if (index !== currentIndex) highlight(index);
  });
  graph.addEventListener("pointerleave", () => highlight(null));
  graph.addEventListener("blur", () => {
    graph.setAttribute("aria-label", "近期请求吞吐曲线。可用方向键查看各请求。");
    highlight(null);
  });
  graph.addEventListener("keydown", event => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.key === "ArrowLeft" ? -1 : 1;
    const index = currentIndex == null ? (step < 0 ? points.length - 1 : 0) : currentIndex + step;
    highlight(Math.max(0, Math.min(points.length - 1, index)), true);
  });
  highlight(null);
  return chart;
}

const stateWords = { running: "运行中", idle: "空闲", aborted: "已中断", done: "完成" };
const stateWord = state => stateWords[state] ?? missing;
const level = value => value > 92 ? "bad" : value > 80 ? "warn" : "normal";
const age = (now, at) => isMetric(at) ? Math.max(0, now - at) : null;
const runningCount = agents => agents.filter(agent => agent.state === "running").length;
const compactCount = value => {
  const count = tokens(value);
  return (count.text ?? count).replace(/\.0([kMB])$/, "$1");
};

function elapsed(ms, compact = false) {
  if (!isMetric(ms)) return missing;
  const seconds = Math.floor(ms / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  const remainder = seconds % 60;
  const padded = value => String(value).padStart(2, "0");
  if (compact) return `${hours ? `${hours}:${padded(minutes)}` : minutes}:${padded(remainder)}`;
  if (hours) return `${hours}小时${minutes}分${padded(remainder)}秒`;
  return minutes ? `${minutes}分${padded(remainder)}秒` : `${remainder}秒`;
}

function relative(ms, future = false) {
  if (!isMetric(ms)) return "";
  if (ms < 60_000) return future ? "即将重置" : "刚刚";
  const minutes = future ? Math.ceil(ms / 60_000) : Math.floor(ms / 60_000);
  const amount = minutes >= 1440 ? `${Math.floor(minutes / 1440)}天`
    : minutes >= 60 ? `${Math.floor(minutes / 60)}小时` : `${minutes}分钟`;
  return amount + (future ? "后重置" : "前");
}

function statusDot(state) {
  const dot = element("span", `state-dot ${state ?? ""}`);
  dot.setAttribute("aria-hidden", "true");
  return dot;
}

function chip(text, className = "") {
  return element("span", `chip ${className}`, text);
}

function card(title, className = "", accessory = null) {
  const section = element("section", `card ${className}`);
  const heading = element("header", "card-head");
  heading.append(element("h3", null, title));
  if (accessory) heading.append(accessory);
  section.append(heading);
  return section;
}

function describeModel(model, effort) {
  return [model, effort].filter(Boolean).join(" · ") || missing;
}

function visibleMessageRate(agent) {
  const value = agent?.latestVisibleMessageRate?.tokensPerSecond;
  let text = missing;
  if (agent?.state !== "aborted" && isPositive(value)) text = `${value < 0.1 ? "<0.1" : number(value)} token/s`;
  const line = element("div", "meta message-rate");
  line.title = "本轮最近一条有计时的已完成可见消息的平均输出速度。使用 Codex 记录的消息 token 和起止时间。";
  line.append(element("span", null, "最近可见消息"), " ", element("span", "message-rate-value", text));
  return line;
}

function mainCard(live, clocks) {
  const section = card("主智能体", "main-card");
  const state = live?.state;
  const line = element("div", "state-line");
  const label = element("div", "state-word");
  if (state) label.append(statusDot(state));
  label.append(element("strong", null, stateWord(state)));
  const timing = element("span", "state-duration");
  line.append(label, timing);
  section.append(line);
  if (state === "running") {
    const activity = element("div", "meta activity");
    const quiet = element("span");
    activity.append(chip(live.activeTool?.label ?? "思考中"), quiet);
    section.append(activity);
    clocks.push(now => {
      timing.textContent = `本轮 ${elapsed(age(now, live.turnStartedAt))}`;
      const gap = age(now, live.lastEventAt);
      quiet.textContent = gap > 120_000 ? `· 无新记录 ${Math.floor(gap / 60_000)}分钟` : "";
    });
  } else if (state === "idle") {
    clocks.push(now => {
      const ago = relative(age(now, live.lastTurnEndedAt));
      timing.textContent = [isMetric(live.lastTurnMs) ? `上轮 ${elapsed(live.lastTurnMs)}` : "", ago].filter(Boolean).join(" · ");
    });
  }
  section.append(element("div", "meta", describeModel(live?.model, live?.effort)), visibleMessageRate(live));
  return section;
}

function resourceRow(label, pct) {
  const row = element("div", "resource");
  const line = element("div", "resource-line");
  const value = element("span", "resource-value", missing);
  const track = element("div", "bar-track");
  track.setAttribute("aria-hidden", "true");
  if (isMetric(pct)) {
    const fill = element("span", "bar-fill");
    fill.dataset.level = level(pct);
    fill.style.width = `${Math.min(100, pct)}%`;
    track.append(fill);
  }
  line.append(element("span", "resource-label", label), value);
  row.append(line, track);
  return { row, value };
}

function resourcesCard(resources, clocks) {
  const section = card("资源");
  const { contextPct, contextUsed, contextWindow, quota = [] } = resources ?? {};
  const context = resourceRow("上下文", contextPct);
  const usage = isMetric(contextUsed) || isMetric(contextWindow)
    ? `${compactCount(contextUsed)} / ${compactCount(contextWindow)}` : null;
  if (isMetric(contextPct) || usage) {
    context.value.textContent = [isMetric(contextPct) ? percent(contextPct) : null, usage].filter(Boolean).join(" · ");
  }
  if (usage) {
    context.value.title = `${number(contextUsed)} / ${number(contextWindow)}`;
  }
  section.append(context.row);
  const defaults = [["primary", "5 小时"], ["secondary", "每周"]];
  for (const [key, label] of defaults) {
    const sample = quota.find(item => item.label === label) ??
      quota.find(item => item.key === key && !defaults.some(([, known]) => known === item.label));
    const quotaRow = resourceRow(`${sample?.label ?? label}额度`, sample?.usedPct);
    if (sample) {
      clocks.push(now => {
        const reset = !isMetric(sample.resetsAt) ? ""
          : sample.resetsAt < now ? "已到重置时间" : relative(sample.resetsAt - now, true);
        quotaRow.value.textContent = [`已用 ${percent(sample.usedPct)}`, reset].filter(Boolean).join(" · ");
      });
    }
    section.append(quotaRow.row);
  }
  return section;
}

function agentsCard(agents, open, clocks) {
  const count = runningCount(agents);
  const section = card("子智能体", "agents-card", chip(`${count} 运行 / ${agents.length}`, "agent-chip"));
  const ordered = [...agents].sort((a, b) => (b.state === "running") - (a.state === "running") ||
    (b.updatedAt ?? -1) - (a.updatedAt ?? -1));
  const list = element("div", "agent-list");
  const more = element("details");
  more.dataset.fold = "agents";
  more.open = open;
  more.append(element("summary", null, `显示全部 ${agents.length} 个`));

  for (const [index, agent] of ordered.entries()) {
    const row = element("div", "agent");
    row.style.setProperty("--agent-indent", `${Math.max(0, agent.depth - 1) * 12}px`);
    const head = element("div", "agent-head");
    const identity = element("div", "agent-identity");
    const name = element("strong", "agent-name", agent.nickname ?? missing);
    name.title = `${name.textContent} · ${stateWord(agent.state)}`;
    identity.append(statusDot(agent.state), name);
    if (agent.role) {
      const role = chip(agent.role, "role-chip");
      role.title = agent.role;
      identity.append(role);
    }
    const timing = element("span", "agent-duration");
    timing.setAttribute("aria-label", stateWord(agent.state));
    clocks.push(now => {
      timing.textContent = agent.state === "running" ? elapsed(age(now, agent.startedAt), true)
        : [stateWord(agent.state), relative(age(now, agent.endedAt))].filter(Boolean).join(" · ");
    });
    head.append(identity, timing);

    const meta = element("div", "meta agent-meta");
    const primary = element("div", "agent-meta-primary");
    const model = element("span", "agent-model", describeModel(agent.model, agent.effort));
    model.title = model.textContent;
    if (agent.state === "running" && agent.activeTool) {
      const tool = chip(agent.activeTool.label);
      tool.title = agent.activeTool.label;
      primary.append(tool);
    }
    const total = tokens(agent.totalTokens);
    const tokenCount = element("span", "agent-tokens", total.text ?? total);
    if (total.title) tokenCount.title = total.title;
    primary.append(tokenCount);
    meta.append(primary, model);

    row.append(head, meta, visibleMessageRate(agent));
    (index < 5 ? list : more).append(row);
  }
  if (ordered.length > 5) list.append(more);
  section.append(list);
  return section;
}

function statTiles(entries, unit = null) {
  const list = element("dl", unit ? "stat-grid rates" : "stat-grid");
  for (const [label, value, description] of entries) {
    const tile = element("div", "stat");
    const term = element("dt", null, label);
    if (description) term.title = description;
    const text = value.text ?? value;
    const definition = element("dd", text === missing ? "unavailable" : "");
    if (text === missing) definition.textContent = text;
    else if (unit) {
      definition.append(element("span", "stat-speed", text), " ", element("span", "stat-unit", unit));
      definition.title = `${text} ${unit}`;
    } else text.split(missing).forEach((part, index) => {
      if (index > 0) definition.append(element("span", "unavailable", missing));
      definition.append(part);
    });
    if (value.title) definition.title = value.title;
    tile.append(term, definition);
    list.append(tile);
  }
  return list;
}

function statsCard(metrics, open) {
  const section = card("会话统计");
  const overview = [["轮次 / 步数", pair(metrics.turns, metrics.steps)], ["累计 Token", tokens(metrics.totalTokens)]];
  if (isMetric(metrics.costUsd)) overview.push(["API 参考费用", money(metrics.costUsd)]);
  overview.push(["缓存命中", percent(metrics.cacheHitPct)]);
  section.append(statTiles(overview), statTiles([
    ["平均", number(metrics.averageTps)],
    ["峰值", number(metrics.peakTps), "峰值为单次请求的最高平均速度。"],
    ["最近速度", number(metrics.latestTps)],
  ], "tok/s"));
  const chart = trendChart(metrics);
  if (chart) section.append(chart);

  const more = element("details");
  more.dataset.fold = "stats";
  more.open = open;
  more.append(element("summary", null, "更多统计"), rows([
    ["输入", tokens(metrics.inputTokens), "未命中缓存的输入 Token。"],
    ["缓存读取", tokens(metrics.cachedTokens)],
    ["输出", tokens(metrics.outputTokens)],
    ["思考 Token", reasoning(metrics), "思考 Token 已计入输出，也包含在累计 Token 中。"],
    ["请求次数", number(metrics.requests)],
    ["错误次数", number(metrics.errors)],
    ["工具调用", number(metrics.toolCalls)],
  ]));
  const timing = element("div", "timing");
  timing.append(rows([
    ["模型用时", duration(metrics.modelMs)],
    ["工具用时", duration(metrics.toolMs)],
    ["首 Token 延迟", latency(metrics.ttftMs), "模型请求的平均首 Token 延迟。"],
  ]));
  section.append(more, timing);

  const child = metrics.subagents;
  if (!(isMetric(child?.count) && child.count > 0)) return section;
  const subagents = element("div", "totals");
  const heading = element("h3", null, "子智能体汇总");
  heading.append(element("span", "count", number(child.count)));
  const entries = [
    ["子智能体 Token", tokens(child.totalTokens)],
    ["含子智能体总计", tokens(child.combinedTokens)],
    ["请求 / 工具调用", pair(child.requests, child.toolCalls)],
  ];
  if (isMetric(child.cacheHitPct)) entries.push(["子智能体缓存命中", percent(child.cacheHitPct)]);
  if (isMetric(child.costUsd)) entries.push(["子智能体参考费用", money(child.costUsd)]);
  if (isMetric(child.combinedCostUsd)) entries.push(["含子智能体总费用", money(child.combinedCostUsd)]);
  subagents.append(heading, rows(entries));
  section.append(subagents);
  return section;
}

function renderPanel(panel, snapshot, folds) {
  const clocks = [];
  const metrics = snapshot.metrics ?? {};
  const header = element("header", "panel-header");
  const title = element("h2", null, "智能体状态");
  title.id = "codex-parity-heading";
  const freshness = element("span", "meta freshness");
  const dot = statusDot();
  const updated = element("span");
  const at = metrics.live?.lastEventAt;
  clocks.push(now => {
    const gap = age(now, at);
    const recent = gap !== null && gap < 10_000;
    dot.hidden = !recent;
    updated.textContent = recent ? "实时" : isMetric(at) ? `更新于 ${timeLabel(at)}` : missing;
  });
  freshness.append(dot, updated);
  header.append(title, freshness);
  panel.replaceChildren(header, mainCard(metrics.live, clocks), resourcesCard(metrics.resources, clocks));
  if (metrics.agents?.length) panel.append(agentsCard(metrics.agents, folds.agents, clocks));
  panel.append(statsCard(metrics, folds.stats));
  if (snapshot.status === "loading" || snapshot.status === "unavailable") {
    panel.append(element("p", "status", snapshot.status === "loading" ? "正在读取会话统计…" : "当前会话统计暂不可用"));
  }
  return clocks;
}

function visible(node) {
  return node.getClientRects().length > 0 && !node.closest(blockedSelector) &&
    getComputedStyle(node).visibility === "visible";
}

function locateActions() {
  const previewToggles = [...document.querySelectorAll(`${previewToggleSelector}[aria-pressed="true"]`)].filter(visible);
  if (previewToggles.length) {
    const [toggle] = previewToggles;
    const actions = toggle.closest("[data-control-group]");
    if (previewToggles.length !== 1 || !actions || !toggle.closest('[data-app-shell-workspace="true"]')) return null;
    return { surface: actions, actions, preview: true };
  }
  // ComposerLayout's AdaptiveFooter and FooterActions in the installed Codex renderer.
  const bodies = [...document.querySelectorAll(bodySelector)].filter(visible);
  if (bodies.length !== 1) return null;
  const [body] = bodies;
  const footers = [...body.querySelectorAll(footerSelector)].filter(footer =>
    footer.closest(bodySelector) === body && visible(footer));
  if (footers.length !== 1) return null;
  const groups = [...footers[0].querySelectorAll(`:scope > ${trailingSelector}`)].filter(visible);
  if (groups.length !== 1) return null;
  const actions = [...groups[0].querySelectorAll(
    ":scope > .flex.min-w-0.items-center.justify-end > .flex.shrink-0.items-center",
  )].filter(group => visible(group) && [...group.querySelectorAll('button, [role="button"]')].some(visible));
  return actions.length === 1 ? { surface: body, actions: actions[0], preview: false } : null;
}

function createHud() {
  const host = element("span");
  host.setAttribute("data-codex-parity-hud", "");
  const shadow = host.attachShadow({ mode: "open" });
  const style = element("style", null, css);
  const trigger = element("button", "trigger");
  trigger.type = "button";
  trigger.setAttribute("aria-label", "智能体状态");
  trigger.setAttribute("aria-haspopup", "dialog");
  trigger.setAttribute("aria-controls", "codex-parity-panel");
  trigger.setAttribute("aria-expanded", "false");
  const gauge = svg("svg", { class: "gauge", width: 17, height: 17, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor",
    "stroke-width": 1.75, "stroke-linecap": "round", "aria-hidden": "true" });
  const needle = svg("path", { d: "M12 14l0-5.4" });
  gauge.append(svg("path", { d: "M4.5 17a8 8 0 1 1 15 0M7.5 18.5h9" }), needle,
    svg("circle", { cx: 12, cy: 14, r: 1.35, fill: "currentColor", stroke: "none" }));
  const dot = statusDot();
  const label = element("span", "trigger-label");
  const agents = element("span", "trigger-agents");
  const timer = element("span", "trigger-time");
  const context = element("span", "context");
  const ring = svg("svg", { width: 14, height: 14, viewBox: "0 0 14 14", fill: "none",
    "stroke-width": 2.25, "aria-hidden": "true" });
  const circle = { cx: 7, cy: 7, r: 5.25 };
  const arc = svg("circle", { ...circle, class: "ring-value", pathLength: 100,
    transform: "rotate(-90 7 7)", "stroke-linecap": "round" });
  ring.append(svg("circle", { ...circle, class: "ring-track" }), arc);
  const contextValue = element("span", "context-value");
  context.append(ring, contextValue);
  trigger.append(gauge, dot, label, agents, timer, context);
  const panel = element("div", "panel");
  panel.id = "codex-parity-panel";
  panel.setAttribute("popover", "manual");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-labelledby", "codex-parity-heading");
  shadow.append(style, trigger, panel);

  const events = new AbortController();
  const eventOptions = { signal: events.signal };
  const capture = { capture: true, ...eventOptions };
  let disposed = false;
  let open = false;
  let surface = null;
  let preview = false;
  let snapshot = { threadId: null, status: "empty", metrics: null };
  let renderToken = null;
  let signature = null;
  let lease;
  let ticker;
  let frame;
  let lastLocation = null;
  let lastSelection = null;
  let folds = {};
  let panelClocks = [];

  function rememberFolds() {
    for (const details of panel.querySelectorAll("details[data-fold]")) folds[details.dataset.fold] = details.open;
  }

  function close(restoreFocus = false) {
    if (!open) return;
    open = false;
    if (panel.matches(":popover-open")) panel.hidePopover();
    trigger.setAttribute("aria-expanded", "false");
    rememberFolds();
    panel.replaceChildren();
    folds.stats = false;
    panelClocks = [];
    if (restoreFocus && host.isConnected) trigger.focus({ preventScroll: true });
  }

  function position() {
    if (!open || !host.isConnected) return;
    const anchor = trigger.getBoundingClientRect();
    const width = document.documentElement.clientWidth;
    const height = document.documentElement.clientHeight;
    const zoom = panel.currentCSSZoom || 1;
    const room = preview ? height - anchor.bottom - 16 : anchor.top - 16;
    const limit = Math.min(height * .8, height - 16, room >= 54 ? room : height - 16);
    // Viewport measurements include Codex's CSS zoom. Inline sizes and
    // offsets are in the popover's own CSS pixels.
    panel.style.maxWidth = `${Math.max(0, (width - 16) / zoom)}px`;
    panel.style.maxHeight = `${Math.max(0, limit / zoom)}px`;
    const card = panel.getBoundingClientRect();
    const left = Math.max(8, Math.min(width - card.width - 8, anchor.right - card.width));
    const offset = preview ? anchor.bottom + 8 : anchor.top - card.height - 8;
    const top = Math.max(8, Math.min(height - card.height - 8, offset));
    panel.style.left = `${left / zoom}px`;
    panel.style.top = `${top / zoom}px`;
  }

  function fitCapsule() {
    host.toggleAttribute("data-compact", preview || (surface?.getBoundingClientRect().width ?? 0) < 620);
  }

  function syncContextIndicator() {
    const candidates = host.parentElement?.querySelectorAll(nativeContextSelector) ?? [];
    const hasNative = [...candidates].some(node => visible(node) &&
      (node.checkVisibility?.({ opacityProperty: true }) ?? true));
    context.hidden = hasNative;
    gauge.toggleAttribute("hidden", !hasNative || !dot.hidden);
  }

  function resizeHud() {
    fitCapsule();
    syncContextIndicator();
    position();
  }

  const resize = new ResizeObserver(resizeHud);

  function mount() {
    const match = locateActions();
    if (!match) {
      close();
      host.remove();
      resize.disconnect();
      surface = null;
      clearInterval(ticker);
      ticker = undefined;
      return;
    }
    if (host.parentElement !== match.actions) {
      close();
      match.actions.prepend(host);
    }
    preview = match.preview;
    if (surface !== match.surface) {
      resize.disconnect();
      surface = match.surface;
      fitCapsule();
      resize.observe(surface);
      resize.observe(trigger);
      resize.observe(panel);
    }
    const scheme = getComputedStyle(surface).colorScheme;
    const theme = surface.closest('[data-theme="dark"], [data-theme="light"]')?.dataset.theme;
    const dark = theme === "dark" || (theme == null && (scheme === "dark" || surface.closest(".dark") != null));
    host.toggleAttribute("data-dark", dark);
    host.toggleAttribute("data-light", !dark && (theme === "light" || scheme === "light"));
    syncContextIndicator();
    position();
    if (snapshot.metrics && ticker === undefined) ticker = setInterval(tick, 1000);
  }

  function tick() {
    const now = Date.now();
    const live = snapshot.metrics?.live;
    const state = live?.state;
    const elapsedMs = age(now, live?.turnStartedAt);
    if (state === "running") timer.textContent = elapsed(elapsedMs, true);
    const stateText = state ? `主智能体${stateWord(state)}` : "主智能体状态 —";
    const details = [stateText];
    if (state === "running" && isMetric(elapsedMs)) details.push(`本轮 ${elapsed(elapsedMs)}`);
    const all = snapshot.metrics?.agents ?? [];
    const count = runningCount(all);
    if (count > 0) details.push(`子智能体 ${count}/${all.length} 运行中`);
    details.push(`上下文 ${contextValue.textContent}`);
    const description = details.join("，");
    if (trigger.title !== description) {
      trigger.title = description;
      trigger.setAttribute("aria-label", description);
    }
    for (const read of panelClocks) read(now);
  }

  function applySnapshot(reset = false) {
    const metrics = snapshot.metrics;
    const state = metrics?.live?.state;
    const showState = state === "running" || state === "aborted";
    const all = metrics?.agents ?? [];
    const running = runningCount(all);
    dot.hidden = label.hidden = !showState;
    dot.className = `state-dot ${state ?? ""}`;
    label.textContent = showState ? stateWord(state) : "";
    agents.hidden = !showState || running === 0;
    agents.textContent = running ? `子 ${running}/${all.length}` : "";
    timer.hidden = state !== "running";
    if (timer.hidden) timer.textContent = "";
    const pct = metrics?.resources?.contextPct;
    context.dataset.level = level(pct);
    contextValue.textContent = percent(pct);
    arc.toggleAttribute("hidden", !isPositive(pct));
    arc.setAttribute("stroke-dasharray", `${isMetric(pct) ? Math.min(100, pct) : 0} 100`);
    const value = [metrics?.latestTps, metrics?.averageTps].find(isPositive);
    const rotation = value != null ? Math.min(100, -95 + 195 * Math.log1p(value / 15) / Math.log(17)) : -75;
    needle.setAttribute("transform", `rotate(${rotation} 12 14)`);
    syncContextIndicator();
    if (reset || !metrics) {
      clearInterval(ticker);
      ticker = undefined;
    }
    if (reset) folds = {};
    if (open) {
      const focus = !reset && shadow.activeElement?.matches("summary") ? shadow.activeElement.parentElement.dataset.fold : null;
      const scrollTop = reset ? 0 : panel.scrollTop;
      if (!reset) rememberFolds();
      panelClocks = renderPanel(panel, snapshot, folds);
      tick();
      position();
      panel.scrollTop = scrollTop;
      if (focus) panel.querySelector(`[data-fold="${focus}"] > summary`)?.focus({ preventScroll: true });
      if (reset && !shadow.activeElement) trigger.focus({ preventScroll: true });
    } else {
      tick();
    }
  }

  function selection() {
    return document.querySelector(selectedSelector)?.getAttribute("data-app-action-sidebar-thread-id") ?? null;
  }

  function clearStaleView() {
    const selected = selection();
    if (lastLocation === location.href && lastSelection === selected) return;
    lastLocation = location.href;
    lastSelection = selected;
    snapshot = { threadId: null, status: "loading", metrics: null };
    signature = null;
    applySnapshot(true);
  }

  function affectsToolbar(change) {
    if (change.type === "attributes") {
      if (change.attributeName === "aria-pressed") return change.target.matches(previewToggleSelector);
      if (change.attributeName === "data-app-shell-workspace-layout-toggle") return true;
      if (["aria-label", "role", "style"].includes(change.attributeName)) {
        return change.target.closest(footerSelector) != null || change.target.contains(host);
      }
      return change.attributeName === "aria-current" || change.attributeName === "data-app-action-sidebar-thread-id" ||
        change.target === document.documentElement ||
        change.target.contains(host) || change.target.matches(bodySelector) ||
        change.target.closest(footerSelector) != null || change.target.querySelector(bodySelector) != null;
    }
    if (!host.isConnected || change.target.closest?.(footerSelector)) return true;
    return [...change.addedNodes, ...change.removedNodes].some(node => node.nodeType === Node.ELEMENT_NODE &&
      (node.matches(mountSelectors) || node.querySelector(mountSelectors) != null));
  }

  const observer = new MutationObserver(changes => {
    if (frame !== undefined) return;
    if (!changes.some(affectsToolbar) && lastLocation === location.href) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      clearStaleView();
      mount();
    });
  });

  function update(next) {
    if (disposed) return { attached: false, open: false };
    // Per-document sequence supplied by the daemon, if available.
    if (Number.isSafeInteger(next?.renderToken) && renderToken != null && next.renderToken < renderToken) {
      return { attached: host.isConnected, open };
    }
    if (Number.isSafeInteger(next?.renderToken)) renderToken = next.renderToken;
    lastLocation = location.href;
    lastSelection = selection();
    const normalized = { threadId: typeof next?.threadId === "string" ? next.threadId : null,
      status: next?.status ?? "unavailable", metrics: next?.status === "ready" ? next.metrics ?? null : null };
    if (normalized.status !== "loading") {
      clearTimeout(lease);
      lease = setTimeout(dispose, leaseMs);
    }
    const nextSignature = JSON.stringify(normalized);
    if (signature !== nextSignature) {
      const reset = snapshot.threadId !== normalized.threadId;
      snapshot = normalized;
      signature = nextSignature;
      applySnapshot(reset);
    }
    mount();
    return { attached: host.isConnected, open };
  }

  function dispose() {
    if (disposed) return;
    close();
    disposed = true;
    events.abort();
    resize.disconnect();
    observer.disconnect();
    clearTimeout(lease);
    clearInterval(ticker);
    if (frame !== undefined) cancelAnimationFrame(frame);
    host.remove();
    if (window.__codexParityHud === api) delete window.__codexParityHud;
  }

  trigger.addEventListener("click", () => {
    clearStaleView();
    if (open) { close(true); return; }
    panelClocks = renderPanel(panel, snapshot, folds);
    tick();
    panel.style.visibility = "hidden";
    panel.showPopover();
    open = true;
    trigger.setAttribute("aria-expanded", "true");
    panel.scrollTop = 0;
    position();
    panel.style.visibility = "";
  });
  window.addEventListener("pointerdown", event => {
    if (open && !event.composedPath().includes(host)) close();
  }, capture);
  window.addEventListener("keydown", event => {
    if (!open || event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  }, capture);
  window.addEventListener("resize", resizeHud, eventOptions);
  window.addEventListener("scroll", position, capture);
  window.addEventListener("hashchange", clearStaleView, eventOptions);
  window.addEventListener("popstate", clearStaleView, eventOptions);
  window.navigation?.addEventListener("currententrychange", clearStaleView, eventOptions);
  observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true,
    attributeFilter: ["aria-current", "aria-hidden", "aria-label", "aria-pressed", "role", "style", "hidden", "inert", "class", "data-theme", "data-composer-body",
      "data-composer-layout", "data-composer-footer-responsive", "data-composer-rows", "data-composer-trailing-controls",
      "data-app-action-sidebar-thread-id", "data-app-shell-workspace-layout-toggle"] });

  const api = { version, update, dispose };
  return api;
}

if (typeof HTMLElement.prototype.showPopover !== "function") return { attached: false, open: false };
window.__codexParityHud = createHud();
return window.__codexParityHud.update(view);
