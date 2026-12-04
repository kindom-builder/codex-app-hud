// Run with node tests/parity-ui.browser.mjs, optionally setting PARITY_TEST_CHROME.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const chrome = process.env.PARITY_TEST_CHROME ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const source = readFileSync(new URL("../src/injector/parity-ui.js", import.meta.url), "utf8");
const temp = mkdtempSync(join(tmpdir(), "codex-parity-browser-"));
const fixture = `<!doctype html><html data-theme="dark"><meta charset="utf-8"><style>
  html[data-theme="dark"] { color-scheme: dark; }
  html[data-theme="light"] { color-scheme: light; }
  html[data-theme="dark"] [data-composer-body]:not(.no-theme-tokens) {
    --color-token-dropdown-background: #302a37;
    --color-token-dropdown-foreground: #e4d9ee;
  }
  html[data-theme="light"] [data-composer-body]:not(.no-theme-tokens) {
    --color-token-dropdown-background: rgb(251, 245, 239);
    --color-token-dropdown-foreground: #575279;
  }
  body { margin: 0; height: 100vh; display: grid; align-items: end; font: 14px system-ui; }
  [data-composer-body] { margin: 12px; padding: 8px; overflow: hidden; border: 1px solid #888; }
  [data-composer-footer-responsive] { display: grid; grid-template-columns: minmax(0, 1fr) auto; }
  .flex { display: flex; } .min-w-0 { min-width: 0; } .shrink-0 { flex-shrink: 0; }
  .items-center { align-items: center; } .justify-end { justify-content: end; }
</style><a data-app-action-sidebar-thread-id="local:example" aria-current="page">会话</a>
<div data-composer-body data-composer-layout="multiline">
  <div contenteditable="true" id="editor">草稿</div>
  <div data-composer-footer-responsive data-composer-rows="responsive">
    <div data-composer-leading-controls><button type="button">权限</button></div>
    <div data-composer-trailing-controls="true"><div class="flex min-w-0 items-center justify-end">
      <div class="flex shrink-0 items-center" id="actions">
        <span role="img" aria-label="上下文使用情况：20%">◔</span>
        <button type="button" id="send">发送</button>
      </div>
    </div></div>
  </div>
</div></html>`;

async function check(fixture, source, reduced) {
  const expect = (condition, message) => { if (!condition) throw Error(message); };
  const frame = (width, height) => new Promise(resolve => {
    const node = document.createElement("iframe");
    node.width = width;
    node.height = height;
    node.srcdoc = fixture;
    node.onload = () => {
      const win = node.contentWindow;
      // Headless virtual time does not schedule frames in an offscreen iframe.
      win.requestAnimationFrame = callback => win.setTimeout(callback, 0);
      win.cancelAnimationFrame = id => win.clearTimeout(id);
      resolve(win);
    };
    document.body.append(node);
  });
  const gaugeSel = "[data-codex-parity-hud]";
  const gauge = win => win.document.querySelector(gaugeSel);
  const shadow = win => gauge(win).shadowRoot;
  const trigger = win => shadow(win).querySelector(".trigger");
  const hudRing = win => trigger(win).querySelector(".context");
  const hudDial = win => trigger(win).querySelector(".gauge");
  const panel = win => shadow(win).querySelector(".panel");
  const details = win => panel(win).querySelector('[data-fold="stats"]');
  const summary = win => details(win).querySelector("summary");
  const agentDetails = win => panel(win).querySelector('[data-fold="agents"]');
  const mainRate = win => panel(win).querySelector(".main-card .message-rate");
  const childRates = win => [...panel(win).querySelectorAll(".agent .message-rate")];
  const isOpen = win => panel(win).matches(":popover-open");
  const content = win => panel(win).textContent;
  const values = win => Object.fromEntries([...panel(win).querySelectorAll(".row, .stat")]
    .map(row => [row.firstElementChild.textContent, row.lastElementChild]));
  const rows = win => Object.fromEntries(Object.entries(values(win)).map(([label, value]) => [label, value.textContent]));
  const update = (win, snapshot) => win.Function("view", source)(snapshot);
  const testTick = win => new Promise(resolve => win.requestAnimationFrame(() => win.requestAnimationFrame(resolve)));
  const luminosityCanvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const luminance = color => {
    luminosityCanvas.fillStyle = color;
    luminosityCanvas.fillRect(0, 0, 1, 1);
    const [r, g, b] = [...luminosityCanvas.getImageData(0, 0, 1, 1).data].slice(0, 3).map(channel => {
      const value = channel / 255;
      return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
    });
    return .2126 * r + .7152 * g + .0722 * b;
  };
  const textContrast = win => {
    const label = luminance(win.getComputedStyle(panel(win).querySelector(".state-line strong")).color);
    const background = luminance(win.getComputedStyle(panel(win)).backgroundColor);
    return (Math.max(label, background) + .05) / (Math.min(label, background) + .05);
  };
  const trend = Array.from({ length: 16 }, (_, index) => ({
    tps: index % 2 === 0 ? 20 : 40,
    durationMs: index % 2 === 0 ? 3000 : 1000,
    outputTokens: index % 2 === 0 ? 60 : 40,
    ts: 1740000000000 + index * 1000,
    model: '<img id="unexpected-html">gpt-test',
  }));
  trend.splice(4, 0, { tps: 500, durationMs: 1000, outputTokens: 500, kind: "checkpoint" },
    { tps: 500, durationMs: 1000, outputTokens: 500, role: "compaction" });
  const now = Date.now();
  const activeTool = { name: "apply_patch", label: "修改文件", startedAt: now - 1100 };
  const messageRate = tokensPerSecond => ({ tokensPerSecond, completedAt: now - 2500 });
  const messageTitle = "本轮最近一条有计时的已完成可见消息的平均输出速度。使用 Codex 记录的消息 token 和起止时间。";
  const agents = Array.from({ length: 7 }, (_, i) => ({
    id: `agent-${i}`, nickname: `测试智能体 ${i + 1}`, role: "worker", model: "gpt-test", effort: "low",
    depth: i === 1 ? 2 : 1, state: i < 3 ? "running" : i === 6 ? "aborted" : "done",
    startedAt: now - (i + 1) * 38000, endedAt: i < 3 ? null : now - 180000,
    updatedAt: now - i * 1000, activeTool: i === 1 ? activeTool : null, totalTokens: 1_500_000,
    latestVisibleMessageRate: [messageRate(25.6), messageRate(9.2), null, messageRate(17.4), messageRate(0.04), null, messageRate(50)][i],
  }));
  const aView = { threadId: "a", status: "ready", renderToken: 5, metrics: {
    turns: 8, steps: 16, totalTokens: 64355, costUsd: 0.165, cacheHitPct: 73.4,
    inputTokens: 5040, cachedTokens: 58600, outputTokens: 715, reasoningTokens: 300,
    averageTps: 25, peakTps: 40, latestTps: 40, requests: 16, errors: 0, toolCalls: 5,
    toolMs: 30000, ttftMs: 800, trend,
    live: { state: "running", turnStartedAt: now - 134_000, lastEventAt: now, model: "gpt-test", effort: "high", activeTool,
      latestVisibleMessageRate: messageRate(58.2) },
    resources: { contextPct: 62, contextUsed: 158_000, contextWindow: 256_000, quota: [
      { key: "primary", label: "5 小时", usedPct: 81, resetsAt: now + 7_200_000 },
      { key: "secondary", label: "每周", usedPct: 93 },
    ] },
    agents: [agents[6], agents[5], agents[2], agents[0], agents[4], agents[3], agents[1]],
    subagents: { count: 7, totalTokens: 5_456_789, combinedTokens: 1_234_567_890, toolCalls: 7 },
  } };
  const bView = { threadId: "b", status: "ready", renderToken: 5, metrics: {
    totalTokens: 301, outputTokens: 0, latestTps: 0, inputTokens: 1_999, modelMs: 123456 * 3600000 + 3599000,
    trend: [{ tps: 18 }, { tps: 0 }],
    live: { state: "idle", lastTurnMs: 302000, lastTurnEndedAt: now - 180000, lastEventAt: now - 180000 },
  } };
  const [a, b] = await Promise.all([frame(880, 600), frame(340, 490)]);
  const nativeRing = win => win.document.querySelector("#actions > [role=img]");
  const originalNative = nativeRing(a).outerHTML;
  const bRing = nativeRing(b);
  b.document.querySelector("[data-composer-leading-controls]").append(bRing);
  let clock = now;
  a.Date.now = b.Date.now = () => clock;
  const activeIntervals = new Set();
  const startInterval = a.setInterval.bind(a);
  const stopInterval = a.clearInterval.bind(a);
  a.setInterval = (callback, delay) => {
    const id = startInterval(callback, delay);
    if (delay === 1000) activeIntervals.add(id);
    return id;
  };
  a.clearInterval = id => {
    activeIntervals.delete(id);
    stopInterval(id);
  };
  // Codex's appearance setting applies CSS zoom above the composer.
  b.document.querySelector("[data-composer-body]").style.zoom = "1.2";

  let oldRendererDisposed = false;
  a.__codexParityHud = { version: 6, dispose: () => { oldRendererDisposed = true; } };
  expect(update(a, aView).attached && update(b, bView).attached && oldRendererDisposed,
    "attach to both window contexts and dispose version 6");
  expect(gauge(a).parentElement === a.document.getElementById("actions"), "flow inside native action group");
  expect(update(a, aView).open === false && a.document.querySelectorAll(gaugeSel).length === 1, "idempotent closed injection");
  expect(a.__codexParityHud.version === 7 && trigger(a).innerText.includes("运行中") && trigger(a).innerText.includes("子 3/7") &&
    trigger(a).querySelector(".trigger-agents").textContent === "子 3/7" &&
    trigger(a).getAttribute("aria-label") === trigger(a).title && trigger(a).title.includes("子智能体 3/7 运行中，上下文 62%") &&
    !trigger(a).innerText.includes("token/s") && !trigger(a).title.includes("token/s"),
    "version 7 wide capsule and full accessible label");
  expect(hudRing(a).hidden && nativeRing(a).outerHTML === originalNative && nativeRing(a).getClientRects().length > 0,
    "the native indicator remains visible and unchanged, while the capsule ring is hidden");
  expect(!hudRing(b).hidden && hudDial(b).hasAttribute("hidden") && trigger(b).querySelector(".state-dot").hidden &&
    trigger(b).innerText === "—" && trigger(b).title.includes("主智能体空闲"),
    "idle capsule shows only its ring and percentage when the indicator is outside the action group");
  bRing.setAttribute("aria-label", "Context usage: 20%");
  bRing.removeAttribute("role");
  b.document.querySelector("#actions").append(bRing);
  await testTick(b);
  expect(hudRing(b).hidden && !hudDial(b).hasAttribute("hidden"), "idle capsule uses the dial beside the English native indicator");
  bRing.style.opacity = "0";
  await testTick(b);
  expect(!hudRing(b).hidden && hudDial(b).hasAttribute("hidden"), "a transparent native indicator does not hide the capsule ring");
  bRing.style.opacity = "";
  bRing.setAttribute("aria-label", "Something else");
  await testTick(b);
  expect(!hudRing(b).hidden, "a native indicator relabel is detected without a data update");
  bRing.setAttribute("aria-label", "Context usage: 20%");
  await testTick(b);
  expect(hudRing(b).hidden, "context relabel hides the duplicate ring again");
  bRing.remove();
  await testTick(b);
  expect(!hudRing(b).hidden && hudDial(b).hasAttribute("hidden"), "removing the native indicator restores the idle ring");
  trigger(a).click();
  trigger(b).click();
  expect(isOpen(a) && isOpen(b), "isolated open state in two window contexts");
  expect(rows(a)["累计 Token"] === "64.4k" && rows(b)["累计 Token"] === "301", "isolated statistics");
  expect(values(a)["累计 Token"].title === "64,355" && rows(a)["子智能体 Token"] === "5.5M" &&
    values(a)["子智能体 Token"].title === "5,456,789" && rows(a)["含子智能体总计"] === "1.23B" &&
    values(a)["含子智能体总计"].title === "1,234,567,890", "k/M/B display preserves the exact value in the tooltip");
  expect(rows(b)["平均"] === "—" && rows(b)["最近速度"] === "0 tok/s" && rows(b)["输出"] === "0" &&
    rows(b)["输入"] === "2.0k" && rows(b)["缓存读取"] === "—" && !panel(b).querySelector(".chart-svg") &&
    !content(b).includes("API 参考费用") && !content(b).includes("子智能体汇总"), "zero, missing and conditional data");
  expect(b.getComputedStyle(values(b)["平均"]).opacity === "0.45" &&
    !values(b)["平均"].querySelector(".stat-unit") &&
    [...panel(b).querySelectorAll(".resource-value")].every(value => value.textContent === "—") &&
    !panel(b).querySelector(".bar-fill") && content(b).includes("上轮 5分02秒 · 3分钟前") &&
    content(b).includes("更新于 "), "missing tracks, muted placeholders and previous turn");
  const agentRows = win => [...panel(win).querySelectorAll(".agent-name")].map(node => node.textContent);
  expect(content(a).includes("修改文件") && content(a).includes("实时") &&
    panel(a).querySelector(".main-card .state-dot").classList.contains("running") &&
    panel(a).querySelector(".agent-chip").textContent === "3 运行 / 7" &&
    agentRows(a).join("/") === agents.map(agent => agent.nickname).join("/") &&
    panel(a).querySelectorAll(".agent-list > .agent").length === 5 &&
    agentDetails(a).textContent.includes("显示全部 7 个") && !agentDetails(a).open,
    "tool, running pulse, and five sorted agents with folded overflow");
  expect(mainRate(a).textContent === "最近可见消息 58.2 token/s" && mainRate(b).textContent === "最近可见消息 —" &&
    childRates(a).map(node => node.textContent).join("|") === ["25.6 token/s", "9.2 token/s", "—", "17.4 token/s", "<0.1 token/s", "—", "—"]
      .map(value => `最近可见消息 ${value}`).join("|") &&
    [mainRate(a), mainRate(b), ...childRates(a)].every(node => node.title === messageTitle),
    "main, running, done, and aborted child rows show their own latest visible message, with a shared explanation");
  expect(panel(a).querySelector(".resource-value").textContent === "62% · 158k / 256k" &&
    panel(a).querySelectorAll(".resource-value")[1].textContent.includes("2小时后重置") &&
    [...panel(a).querySelectorAll(".bar-fill")].map(fill => fill.dataset.level).join("/") === "normal/warn/bad",
    "resource counts, reset times and strict usage thresholds");
  const fills = [...panel(a).querySelectorAll(".bar-fill")];
  expect(a.getComputedStyle(fills[0].parentElement).height === "5px" &&
    a.getComputedStyle(fills[1]).backgroundColor === "rgb(240, 179, 87)" &&
    a.getComputedStyle(fills[2]).backgroundColor === "rgb(255, 138, 122)" &&
    a.getComputedStyle(fills[0]).backgroundColor === a.getComputedStyle(hudRing(a).querySelector(".ring-value")).stroke,
    "resource tracks are 5px and the accent fill matches the capsule arc, with original warning colors");
  const groups = [...panel(a).querySelectorAll(".timing, .totals")];
  expect(groups.length === 2 && groups.every(group => {
    const style = a.getComputedStyle(group);
    return style.marginBlockStart === "10px" && style.borderBlockStartWidth === "1px";
  }) && panel(a).querySelector(".totals h3 .count").textContent === "7",
  "timing and subagent totals have internal dividers and the summary retains its count");
  const motion = a.matchMedia("(prefers-reduced-motion: reduce)").matches;
  expect(motion === reduced && a.getComputedStyle(trigger(a).querySelector(".state-dot")).animationName === (reduced ? "none" : "pulse"),
    "running pulse follows the browser's reduced motion setting");
  expect(trigger(a).querySelector(".trigger-time").textContent === "2:14" && activeIntervals.size === 1,
    "one local timer starts at the turn timestamp");
  clock += 1000;
  await new Promise(resolve => a.setTimeout(resolve, 1150));
  expect(trigger(a).querySelector(".trigger-time").textContent === "2:15" &&
    content(a).includes("本轮 2分15秒") && trigger(a).title.includes("本轮 2分15秒") &&
    mainRate(a).textContent === "最近可见消息 58.2 token/s",
    "elapsed time ticks locally while the completed visible message rate remains fixed");
  expect(rows(a)["请求 / 工具调用"] === "— / 7" && rows(a)["API 参考费用"] === "$0.17", "partial child and cost evidence");
  update(b, { ...bView, metrics: { ...bView.metrics, trend: [{ tps: 11 }, { tps: 21 }] } });
  expect(panel(b).querySelector(".chart-meta").textContent === "近 2 次 均值 16 tok/s",
    "the mean uses measured speeds when request timing is incomplete");
  update(b, { ...bView, metrics: { ...bView.metrics, trend: [
    { tps: 10, outputTokens: 30, tpsDurationMs: 3000, durationMs: 6000 },
    { tps: 40, outputTokens: 40, tpsDurationMs: 1000, durationMs: 8000 },
  ] } });
  expect(panel(b).querySelector(".chart-meta").textContent === "近 2 次 均值 17.5 tok/s",
    "the weighted mean uses the effective speed interval when available");
  update(b, bView);
  expect(a.getComputedStyle(panel(a)).backgroundColor === "rgb(48, 42, 55)" &&
    a.getComputedStyle(panel(a)).color === "rgb(228, 217, 238)" && textContrast(a) >= 4.5,
    "inherits native dark menu colors and keeps secondary text readable");
  expect([...panel(a).children].map(section => section.querySelector("h2, h3").textContent).join("/") ===
    "智能体状态/主智能体/资源/子智能体/会话统计" &&
    Object.keys(rows(a)).slice(0, 7).join("/") === "轮次 / 步数/累计 Token/API 参考费用/缓存命中/平均/峰值/最近速度",
    "cards and statistics follow the specified order");
  for (const win of [a, b]) {
    const card = panel(win).getBoundingClientRect();
    const dial = trigger(win).getBoundingClientRect();
    expect(card.left >= 7 && card.right <= win.innerWidth - 7 && card.top >= 7 && card.bottom <= dial.top - 7,
      "top-end panel stays inside the viewport despite clipping on composer");
    const expectedLeft = Math.max(8, Math.min(win.innerWidth - card.width - 8, dial.right - card.width));
    expect(card.height <= win.innerHeight * .8 && Math.abs(card.left - expectedLeft) < 1,
      "panel height cap and right alignment");
  }
  expect(panel(b).scrollWidth <= panel(b).clientWidth + 1 && Math.abs(panel(b).currentCSSZoom - 1.2) < .001,
    "zoomed narrow panel fits long labels and numeric values");
  update(b, { ...aView, threadId: bView.threadId, metrics: { ...aView.metrics,
    averageTps: 38.1, peakTps: 154.2, latestTps: 42.6,
  } });
  const speeds = [...panel(b).querySelectorAll(".rates .stat dd")];
  expect(speeds.length === 3 && speeds.every(value => {
    const unit = value.querySelector(".stat-unit");
    const style = b.getComputedStyle(value);
    const numeric = value.firstElementChild;
    return unit?.textContent === "tok/s" && b.getComputedStyle(unit).fontSize === "11px" &&
      style.fontSize === "15px" && style.fontWeight === "600" && style.whiteSpace === "nowrap" &&
      value.clientHeight <= Math.ceil(parseFloat(style.lineHeight)) && numeric.scrollWidth <= numeric.clientWidth + 1;
  }), "each numeric speed and 11px tok/s suffix fits on one line at 340px and 120% " +
    JSON.stringify(speeds.map(value => {
      const style = b.getComputedStyle(value);
      const numeric = value.firstElementChild;
      return [value.textContent, value.clientHeight, style.lineHeight, numeric?.clientWidth, numeric?.scrollWidth];
    })));
  const runningMeta = panel(b).querySelectorAll(".agent-meta")[1];
  const metadata = [...runningMeta.querySelectorAll(".chip, .agent-tokens, .agent-model")];
  expect(metadata.map(node => node.className.trim()).join("/") === "chip/agent-tokens/agent-model" &&
    metadata.slice(0, 2).every(node => node.scrollWidth <= node.clientWidth + 1 && b.getComputedStyle(node).textOverflow !== "ellipsis") &&
    panel(b).scrollWidth <= panel(b).clientWidth + 1, "tool and Token precede the truncatable model without overflow");
  expect([mainRate(b), ...childRates(b).slice(0, 5)].every(node => {
    const bounds = node.getBoundingClientRect();
    const value = node.lastElementChild;
    return node.scrollWidth <= node.clientWidth + 1 && value.scrollWidth <= value.clientWidth + 1 &&
      b.getComputedStyle(value).whiteSpace === "nowrap" && [...node.children]
      .every(part => part.getBoundingClientRect().right <= bounds.right + 1);
  }), "message labels and values fit the main and child rows at 340px and 120% zoom");
  update(b, { threadId: null, status: "empty", metrics: aView.metrics });
  expect(mainRate(b).textContent === "最近可见消息 —" && childRates(b).length === 0 &&
    mainRate(a).textContent === "最近可见消息 58.2 token/s", "a draft clears rates and child rows in only that window");
  update(b, bView);
  expect(!details(a).open, "More statistics start collapsed");
  const more = summary(a);
  const line = more.getBoundingClientRect();
  const collapsedChevron = a.getComputedStyle(more, "::after").transform;
  expect(line.width === details(a).getBoundingClientRect().width, "More statistics spans the full row");
  more.focus();
  expect(shadow(a).activeElement === more, "native summary is keyboard focusable");
  more.click();
  agentDetails(a).open = true;
  expect(details(a).open && a.getComputedStyle(more, "::after").transform !== collapsedChevron &&
    rows(a)["思考 Token"] === "300 (42%)" && rows(a)["错误次数"] === "0", "expanded details and directional chevron");
  const curve = panel(a).querySelector("path.line");
  expect(curve?.getAttribute("d").match(/C/g)?.length === 13 &&
    panel(a).querySelector(".chart-meta").textContent === "近 14 次 均值 25 tok/s", "14 samples and weighted baseline");
  const graph = panel(a).querySelector(".chart-svg");
  graph.dispatchEvent(new a.PointerEvent("pointermove", { clientX: graph.getBoundingClientRect().right - 1 }));
  expect(panel(a).querySelector(".chart-readout").textContent === "#18 40 tok/s" &&
    panel(a).querySelector(".chart-meta").textContent.includes("gpt-test") &&
    !panel(a).querySelector("#unexpected-html"), "chart details and inert model metadata");
  graph.dispatchEvent(new a.PointerEvent("pointerleave"));
  expect(panel(a).querySelector(".chart-readout").textContent === "近期吞吐趋势" &&
    panel(a).querySelector(".chart-meta").textContent === "近 14 次 均值 25 tok/s", "leaving the chart restores its baseline");

  panel(a).scrollTop = 65;
  const scroll = panel(a).scrollTop;
  expect(scroll > 0 && panel(a).scrollHeight > panel(a).clientHeight, "the expanded panel scrolls internally");
  a.document.documentElement.dataset.theme = "light";
  await testTick(a);
  expect(isOpen(a) && details(a).open && agentDetails(a).open && panel(a).scrollTop === scroll && rows(a)["累计 Token"] === "64.4k" &&
    a.getComputedStyle(panel(a)).backgroundColor === "rgb(251, 245, 239)" &&
    a.getComputedStyle(panel(a)).color === "rgb(87, 82, 121)" && textContrast(a) >= 4.5,
    "theme switch keeps open data, fold, scroll, and readable secondary text");
  b.document.querySelector("[data-composer-body]").classList.add("no-theme-tokens");
  expect(b.getComputedStyle(panel(b)).backgroundColor === "rgb(41, 37, 46)" &&
    b.getComputedStyle(panel(b)).color === "rgb(231, 223, 236)", "dark theme has warm fallbacks without native tokens");
  b.document.documentElement.dataset.theme = "light";
  await testTick(b);
  expect(b.getComputedStyle(panel(b)).backgroundColor === "rgb(251, 245, 239)" &&
    b.getComputedStyle(panel(b)).color === "rgb(87, 82, 121)", "light theme has warm fallbacks without native tokens");
  update(b, { ...bView, metrics: { ...bView.metrics,
    live: { state: "running", turnStartedAt: now - 4_000_000, lastEventAt: now - 121_000 },
    resources: { contextPct: 92, quota: [{ key: "primary", label: "每周", usedPct: 80 }] },
  } });
  expect(!trigger(b).querySelector(".state-dot").hidden && trigger(b).innerText.includes("1:06:41") &&
    !trigger(b).innerText.includes("运行中") && trigger(b).title.includes("运行中") &&
    trigger(b).querySelector(".context").dataset.level === "warn" &&
    [...panel(b).querySelectorAll(".resource-value")].map(value => value.textContent).join("/") === "92%/—/已用 80%" &&
    panel(b).querySelectorAll(".bar-fill")[1].dataset.level === "normal" &&
    content(b).includes("思考中") && content(b).includes("· 无新记录 2分钟"),
    "compact capsule, quiet running turn, quota slot reorder and color boundaries");
  update(b, { ...bView, metrics: { live: { state: "aborted", lastEventAt: now, latestVisibleMessageRate: messageRate(99) } } });
  expect(trigger(b).querySelector(".state-dot").classList.contains("aborted") &&
    trigger(b).querySelector(".trigger-time").hidden && trigger(b).title.includes("主智能体已中断") &&
    panel(b).querySelector(".state-word strong").textContent === "已中断" &&
    mainRate(b).textContent === "最近可见消息 —", "interrupted turn uses amber and clears elapsed time and rate");
  update(b, bView);

  update(a, { ...aView, metrics: { ...aView.metrics, toolCalls: 6 } });
  expect(details(a).open && agentDetails(a).open && rows(a)["工具调用"] === "6" && panel(a).scrollTop === scroll &&
    shadow(a).activeElement === summary(a), "same-thread updates preserve expanded details, focus and scroll");
  trigger(a).click();
  trigger(a).click();
  expect(isOpen(a) && !details(a).open && panel(a).scrollTop === 0, "reopening resets fold and scroll");
  summary(a).click();
  a.document.querySelector("[aria-current]").setAttribute("data-app-action-sidebar-thread-id", "local:next");
  await testTick(a);
  expect(isOpen(a) && content(a).includes("正在读取会话统计") && !content(a).includes("64.4k") &&
    !agentDetails(a) && !trigger(a).title.includes("子智能体") && activeIntervals.size === 0 && rows(b)["累计 Token"] === "301" &&
    mainRate(a).textContent === "最近可见消息 —" && mainRate(b).textContent === "最近可见消息 —",
    "route switch clears stale data and keeps the other window isolated");
  const nextView = { ...bView, renderToken: 6 };
  update(a, nextView);
  update(a, aView);
  expect(isOpen(a) && rows(a)["累计 Token"] === "301" && !details(a).open &&
    !trigger(a).title.includes("子智能体") && mainRate(a).textContent === "最近可见消息 —",
    "thread switch resets fold and ignores late updates");
  summary(a).focus();
  summary(a).dispatchEvent(new a.KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
  expect(!isOpen(a) && shadow(a).activeElement === trigger(a) && isOpen(b), "Escape restores trigger focus in one window");
  b.document.getElementById("editor").dispatchEvent(new b.PointerEvent("pointerdown", { bubbles: true }));
  expect(!isOpen(b), "outside pointer closes the panel");

  const preview = await frame(340, 490);
  const previewDocument = preview.document;
  const previewWorkspace = previewDocument.createElement("main");
  previewWorkspace.dataset.appShellWorkspace = "true";
  previewWorkspace.innerHTML = '<header style="position:fixed;right:10px;top:8px;zoom:1.2">' +
    '<div data-control-group style="display:flex;align-items:center">' +
    '<button data-app-shell-workspace-layout-toggle="right-panel" aria-pressed="false">全屏视图</button>' +
    '</div></header>';
  const previewComposer = previewDocument.querySelector("[data-composer-body]");
  previewDocument.body.append(previewWorkspace);
  const fullscreen = previewWorkspace.querySelector("button");
  const controlGroup = fullscreen.parentElement;
  expect(update(preview, aView).attached && gauge(preview).parentElement.id === "actions",
    "split preview keeps the HUD in the composer");
  fullscreen.setAttribute("aria-pressed", "true");
  await testTick(preview);
  expect(gauge(preview)?.parentElement === controlGroup && previewDocument.querySelectorAll(gaugeSel).length === 1,
    "entering full-screen preview moves the HUD to its toolbar even if a composer is visible");
  previewComposer.hidden = true;
  await testTick(preview);
  trigger(preview).click();
  const previewPanel = panel(preview).getBoundingClientRect();
  const previewTrigger = trigger(preview).getBoundingClientRect();
  expect(isOpen(preview) && rows(preview)["累计 Token"] === "64.4k" && previewPanel.top >= previewTrigger.bottom + 7 &&
    previewPanel.right <= preview.innerWidth - 7 && previewPanel.bottom <= preview.innerHeight - 7 &&
    previewDocument.elementFromPoint(previewTrigger.left + 4, previewTrigger.top + 4) === gauge(preview),
    "the zoomed preview HUD remains clickable, keeps its data and opens below the toolbar");
  previewComposer.hidden = false;
  await testTick(preview);
  fullscreen.setAttribute("aria-pressed", "false");
  await testTick(preview);
  expect(gauge(preview)?.parentElement.id === "actions" && !isOpen(preview),
    "leaving full-screen preview restores the composer HUD");
  preview.__codexParityHud.dispose();

  let sent = false;
  a.document.getElementById("send").addEventListener("click", () => { sent = true; });
  a.document.getElementById("send").click();
  expect(sent, "native send keeps its event handler");
  const composer = a.document.querySelector("[data-composer-body]");
  const duplicate = b.document.querySelector("[data-composer-body]").cloneNode(true);
  duplicate.querySelector(gaugeSel).remove();
  a.document.body.append(duplicate);
  expect(!update(a, nextView).attached && !gauge(a), "ambiguous composer fails closed");
  duplicate.remove();
  expect(update(a, nextView).attached, "remount after composer becomes unique");
  composer.querySelector("[data-composer-trailing-controls]").removeAttribute("data-composer-trailing-controls");
  await testTick(a);
  expect(!gauge(a), "unknown toolbar removes only the HUD");
  expect(a.document.getElementById("send") && a.document.getElementById("editor"), "host controls survive selector drift");
  const oldApi = a.__codexParityHud;
  oldApi.dispose();
  oldApi.dispose();
  expect(!a.__codexParityHud && !gauge(a) && activeIntervals.size === 0, "disposal is idempotent and clears the local timer");

  // Simulate the lease expiring without extending the browser run by 12 seconds.
  const nativeSetTimeout = b.setTimeout.bind(b);
  let renewals = 0;
  b.setTimeout = (callback, delay) => {
    if (delay !== 12000) return nativeSetTimeout(callback, delay);
    renewals++;
    return nativeSetTimeout(callback, 0);
  };
  update(b, bView);
  update(b, {threadId: "next", status: "loading", metrics: null});
  await new Promise(resolve => b.setTimeout(resolve, 1));
  expect(!b.__codexParityHud && !gauge(b) && renewals === 1, "local routing does not extend the daemon lease");
}

try {
  const path = join(temp, "fixture.html");
  for (const reduced of [false, true]) {
    writeFileSync(path, `<!doctype html><meta charset="utf-8"><body data-result="pending"><script>
      (${check})(${JSON.stringify(fixture)}, ${JSON.stringify(source)}, ${reduced}).then(() => {
        document.body.dataset.result = "passed";
      }, error => {
        document.body.dataset.result = "failed";
        document.body.prepend(document.createTextNode(error.stack));
      });
    </script>`);
    const output = execFileSync(chrome, ["--headless", "--disable-gpu", "--no-first-run", "--disable-sync",
      "--disable-background-networking", "--disable-component-update", "--host-resolver-rules=MAP * ~NOTFOUND",
      `--user-data-dir=${join(temp, reduced ? "reduced-profile" : "profile")}`,
      "--window-size=1260,740", "--virtual-time-budget=5500",
      ...(reduced ? ["--force-prefers-reduced-motion"] : []),
      "--dump-dom", pathToFileURL(path).href], { encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "pipe"] });
    if (!output.includes('<body data-result="passed">')) {
      const excerpt = output.match(/<body data-result="[^>]+>[^<]*/)?.[0].trim();
      throw Error(excerpt ?? "Chrome did not return the fixture result");
    }
  }
  console.log("Composer parity browser fixture passed with normal and reduced motion");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
