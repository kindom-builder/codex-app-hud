// This payload runs in the existing HUD renderer, with "view" supplied by the daemon.
const id = "cbt-overlay";
const structure = "command-center-6";
const footerSelector = '[data-pip-obstacle="thread-footer"]';
const composerSelector = "[data-composer-body]";
let root = document.getElementById(id) ?? window.__cbtHudRoot;
if (root?.dataset.struct !== structure) {
  root?.__hud?.dispose();
  root?.remove();
  document.getElementById("cbt-mini")?.remove();
  document.getElementById("cbt-tip")?.remove();
  root = null;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(label, className) {
  const node = element("button", className, label);
  node.type = "button";
  return node;
}

const iconPaths = {
  pulse: "M3 12h5l3-6 4 12 3-6h3",
  dashboard: "M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z",
  terminal: "M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z M7 9l3 3-3 3m6 0h4",
  agent: "M12 4v3m-6 0h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zm3 5v1m6-1v1",
  folder: "M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  usage: "M4 20v-5m5 5V9m5 11v-8m5 8V4",
  layers: "M7 4h10l4 5H3zm-3 9h16M5 17h14m-12 4h10",
  plug: "M9 4v5m6-5v5M6 9h12v2a6 6 0 0 1-12 0zm6 8v4",
  clock: "M12 8v4l3 2m6-2a9 9 0 1 1-18 0a9 9 0 0 1 18 0z",
  timer: "M10 2h4m-2 7v5m8-1a8 8 0 1 1-16 0a8 8 0 0 1 16 0z",
  calendar: "M4 5h16v16H4z M8 3v4m8-4v4M4 10h16m-12 4h1m3 0h1m3 0h1m-9 4h1m3 0h1",
  brain: "M12 6a3 3 0 0 0-6-1 3 3 0 0 0-2 5 3 3 0 0 0 0 5 3 3 0 0 0 2 4 3 3 0 0 0 6-1V6a3 3 0 0 1 6-1 3 3 0 0 1 2 5 3 3 0 0 1 0 5 3 3 0 0 1-2 4 3 3 0 0 1-6-1m-6-8 2 1v3m10-4-2 1v3",
  branch: "M6 9v7m3 1c5-1 9-4 9-8M3 6a3 3 0 1 1 6 0a3 3 0 0 1-6 0z M3 19a3 3 0 1 1 6 0a3 3 0 0 1-6 0z M15 6a3 3 0 1 1 6 0a3 3 0 0 1-6 0z",
  notes: "M5 3h14v18H5z M8 8h8m-8 4h8m-8 4h5",
  settings: "M9 4h6l1 3 3 1 2 4-2 4-3 1-1 3H9l-1-3-3-1-2-4 2-4 3-1zm6 8a3 3 0 1 1-6 0a3 3 0 0 1 6 0z",
  expand: "M14 4h6v6m0-6-6 6M4 14v6h6m-6 0 6-6",
  collapse: "M14 4v6h6m-6 0 6-6M4 14h6v6m0-6-6 6",
  check: "M8 12l3 3 5-6m5 3a9 9 0 1 1-18 0a9 9 0 0 1 18 0z",
  alert: "M12 7v6m0 3v.1m9-4.1a9 9 0 1 1-18 0a9 9 0 0 1 18 0z",
  search: "M16 16l4 4m-2-9a7 7 0 1 1-14 0a7 7 0 0 1 14 0z",
  edit: "M14 5l5 5m-1-7 3 3a1 1 0 0 1 0 2L9 20l-6 1 1-6L16 3a1 1 0 0 1 2 0z",
  more: "M5 12h.1m6.9 0h.1m6.9 0h.1",
  arrow: "m9 5 7 7-7 7",
};

function svgElement(tag, attributes) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

function hudIcon(name) {
  const icon = svgElement("svg", { class: "hud-icon", viewBox: "0 0 24 24", "aria-hidden": "true", focusable: "false" });
  icon.append(svgElement("path", { d: iconPaths[name], fill: "none", stroke: "currentColor",
    "stroke-width": "1.75", "stroke-linecap": "round", "stroke-linejoin": "round" }));
  return icon;
}

function contextTone(percent) {
  return percent > 95 ? "red" : percent >= 85 ? "orange" : percent >= 60 ? "amber" : "green";
}

function quotaTone(remaining) {
  return remaining > 50 ? "green" : remaining >= 20 ? "amber" : "red";
}

function displayedQuotas(sample) {
  return [[300, "5h", "5-hour limit"], [10080, "1w", "Weekly limit"]].flatMap(([minutes, short, label]) => {
    const window = sample?.limits?.find(entry => entry.winMin === minutes);
    if (!window) return [];
    const exact = Math.max(0, Math.min(100, 100 - window.pct));
    return [{ minutes, short, label, resetsAt: window.resetsAt, remaining: Math.round(exact), exact }];
  });
}

function quotaCountdown(resetsAt) {
  if (!Number.isFinite(resetsAt) || resetsAt <= 0) return "";
  const left = resetsAt * 1000 - Date.now();
  if (left <= 0) return "Awaiting a new quota sample";
  const minutes = Math.ceil(left / 60000);
  if (minutes < 60) return minutes + "m";
  const hours = Math.floor(minutes / 60);
  return hours >= 24 ? Math.floor(hours / 24) + "d " + (hours % 24) + "h" : hours + "h " + (minutes % 60) + "m";
}

const executionPresentation = {
  Ready: ["neutral", "pulse"], Working: ["blue", "pulse"], Exploring: ["teal", "search"],
  Implementing: ["violet", "edit"], Executing: ["orange", "terminal"], Testing: ["teal", "terminal"],
  "Using tools": ["blue", "plug"], Delegating: ["violet", "agent"], Waiting: ["amber", "clock"],
  Recovering: ["amber", "alert"], Compacting: ["violet", "layers"], Completed: ["green", "check"],
  Failed: ["red", "alert"], Interrupted: ["amber", "alert"],
};

function elapsed(ms) {
  if (!Number.isFinite(ms)) return "";
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? seconds + "s" : Math.floor(seconds / 60) + "m " + String(seconds % 60).padStart(2, "0") + "s";
}

function clock(ms) {
  return Number.isFinite(ms) ? new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
}

function readSetting() {
  try {
    const value = JSON.parse(localStorage.getItem("codex-hud-elements"));
    return value && typeof value === "object" ? value : {};
  }
  catch { return {}; }
}

function skillPlugin(path) {
  const matched = path.match(/\/plugins\/cache\/([^/]+)\/([^/]+)\//);
  return matched ? matched[2] + "@" + matched[1] : null;
}

if (!root) {
  const motionLabel = window.matchMedia("(prefers-reduced-motion: reduce)");
  const compactNumber = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
  const exactNumber = new Intl.NumberFormat();
  root = element("section");
  window.__cbtHudRoot = root;
  root.id = id;
  root.dataset.struct = structure;
  root.setAttribute("aria-label", "Codex HUD");

  const style = element("style", "", `
    #cbt-overlay { --hud-blue:light-dark(#1256a3,#86bbff); --hud-teal:light-dark(#0d6c73,#76d5ce);
      --hud-violet:light-dark(#6d449f,#c3a5ff); --hud-green:light-dark(#1e6747,#82d8aa);
      --hud-amber:light-dark(#825413,#f6cb81); --hud-orange:light-dark(#9b4c15,#edac79); --hud-red:light-dark(#a12b26,#ff9b91);
      --hud-border:var(--color-token-border-default, ButtonBorder);
      --hud-inset:var(--color-token-bg-primary, Canvas);
      --hud-surface:var(--color-token-bg-secondary, light-dark(#f6f7fa,#19191c));
      --hud-card-surface:light-dark(var(--hud-inset),color-mix(in srgb,var(--hud-surface) 92%,CanvasText));
      --hud-quiet:var(--color-token-text-secondary, GrayText); --hud-accent:var(--hud-blue);
      box-sizing:border-box; display:block; container-type:inline-size; padding:3px 0 2px; min-width:0; flex:none; width:100%;
      font:inherit; color:var(--color-token-text-primary, CanvasText); font-size:12px; line-height:1.45; }
    #cbt-overlay [hidden] { display:none !important; }
    #cbt-overlay [data-tone="neutral"] { --hud-accent:var(--hud-quiet); }
    #cbt-overlay [data-tone="teal"] { --hud-accent:var(--hud-teal); }
    #cbt-overlay [data-tone="violet"] { --hud-accent:var(--hud-violet); }
    #cbt-overlay [data-tone="green"] { --hud-accent:var(--hud-green); }
    #cbt-overlay [data-tone="amber"] { --hud-accent:var(--hud-amber); }
    #cbt-overlay [data-tone="orange"] { --hud-accent:var(--hud-orange); }
    #cbt-overlay [data-tone="red"] { --hud-accent:var(--hud-red); }
    #cbt-overlay .hud-icon { display:inline-block; flex:none; width:14px; height:14px; vertical-align:middle; }
    #cbt-overlay .hud-bar { --hud-mini-width:32px; --hud-divider-inset:8px;
      display:flex; align-items:center; min-width:0; flex-wrap:nowrap; gap:8px; white-space:nowrap;
      min-height:29px; margin-inline:9px; padding-block:3px 0; padding-inline-start:8px;
      border-top:1px solid color-mix(in srgb,var(--hud-quiet) 25%,transparent); color:var(--hud-quiet); }
    #cbt-overlay .hud-run { display:inline-flex; flex:none; gap:6px; align-items:center; font-weight:560; }
    #cbt-overlay .hud-glyph { display:flex; justify-content:center; align-items:center; width:12px; height:12px; }
    #cbt-overlay .hud-glyph::before { content:""; display:block; box-sizing:border-box; width:5px; height:5px; border-radius:50%;
      background:currentColor; opacity:.6; }
    #cbt-overlay[data-working="true"] .hud-run, #cbt-overlay .hud-run[data-tone="red"] { color:var(--hud-accent); }
    #cbt-overlay .hud-run:is([data-tone="green"],[data-tone="amber"]) { color:var(--hud-accent); }
    #cbt-overlay[data-working="true"]:not([data-waiting="true"]) .hud-glyph::before { width:12px; height:12px;
      background:conic-gradient(currentColor 0 13deg,transparent 13deg 45deg,
        color-mix(in srgb,currentColor 80%,transparent) 45deg 58deg,transparent 58deg 90deg,
        color-mix(in srgb,currentColor 60%,transparent) 90deg 103deg,transparent 103deg 135deg,
        color-mix(in srgb,currentColor 40%,transparent) 135deg 148deg,transparent 148deg 180deg,
        color-mix(in srgb,currentColor 25%,transparent) 180deg 193deg,transparent 193deg 225deg,
        color-mix(in srgb,currentColor 40%,transparent) 225deg 238deg,transparent 238deg 270deg,
        color-mix(in srgb,currentColor 60%,transparent) 270deg 283deg,transparent 283deg 315deg,
        color-mix(in srgb,currentColor 80%,transparent) 315deg 328deg,transparent 328deg);
      mask-image:radial-gradient(circle,transparent 0 2px,#000 2.5px 5.5px,transparent 6px);
      animation:cbt-hud-orbit 1s steps(8) infinite; opacity:1; }
    #cbt-overlay .hud-glyph .hud-icon { display:none; }
    #cbt-overlay .hud-glyph[data-symbol]::before { display:none; }
    #cbt-overlay .hud-glyph[data-symbol] .hud-icon { display:block; }
    @keyframes cbt-hud-orbit { to { transform:rotate(360deg) } }
    @keyframes cbt-hud-appear { from { opacity:.35; transform:translateY(-2px) } to { opacity:1; transform:translateY(0) } }
    @media (prefers-reduced-motion:reduce) {
      #cbt-overlay *, #cbt-overlay *::before, #cbt-overlay *::after {
      animation:none !important; transition:none !important; } }
    #cbt-overlay .hud-metric { display:inline-flex; gap:4px; align-items:center; white-space:nowrap; font-variant-numeric:tabular-nums; }
    #cbt-overlay .hud-bar > :not([hidden]) ~ .hud-divided:not([hidden]) { padding-inline-start:var(--hud-divider-inset);
      border-inline-start:1px solid color-mix(in srgb,var(--hud-quiet) 37%,transparent); }
    #cbt-overlay .hud-usage-link { padding:0; border:0; background:transparent; color:var(--hud-violet); font:inherit; cursor:pointer; }
    #cbt-overlay :is(.hud-usage-link,.hud-mini):hover { text-decoration:underline; }
    #cbt-overlay .hud-mini { flex:none; min-height:20px; background:transparent; padding:0; border:0;
      font:inherit; font-variant-numeric:tabular-nums; color:var(--hud-accent); cursor:pointer; }
    #cbt-overlay :is(.hud-mini,.hud-timer,.hud-usage-link) .hud-icon { width:13px; height:13px; }
    #cbt-overlay .hud-mini-track { display:block; width:var(--hud-mini-width); height:5px; overflow:hidden;
      border-radius:99px; background:color-mix(in srgb,var(--hud-quiet) 27%,transparent); }
    #cbt-overlay .hud-mini-fill { display:block; height:100%; width:var(--hud-fill,0%); border-radius:inherit;
      background:currentColor; transition:width .18s ease-out,background-color .18s ease-out; }
    #cbt-overlay .hud-repo > .hud-icon { color:var(--hud-blue); margin-inline-end:3px; }
    #cbt-overlay .hud-meter { display:inline-block; width:36px; height:5px; appearance:none; border:0; border-radius:5px;
      overflow:hidden; background:color-mix(in srgb,var(--hud-quiet) 25%,transparent); }
    #cbt-overlay .hud-meter::-webkit-progress-bar { background:transparent; }
    #cbt-overlay .hud-meter::-webkit-progress-value { border-radius:5px; background:var(--hud-accent); }
    #cbt-overlay .hud-meter[data-tone="teal"] { --hud-accent:var(--hud-teal); }
    #cbt-overlay .hud-repo { min-width:0; max-width:150px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    #cbt-overlay .hud-worktree:not([hidden]) .hud-repo-separator { color:var(--hud-quiet); opacity:.75; }
    @container (max-width: 735px) {
      #cbt-overlay .hud-bar { --hud-mini-width:24px; --hud-divider-inset:6px; gap:7px; }
      #cbt-overlay .hud-bar :is(.hud-worktree,.hud-open-label,.hud-repo:not(.hud-has-branch)) { display:none; }
    }
    @container (max-width: 650px) { #cbt-overlay .hud-bar .hud-repo { display:none; } }
    @container (max-width: 610px) {
      #cbt-overlay .hud-bar { --hud-divider-inset:0px; gap:6px; }
      #cbt-overlay .hud-bar > :not([hidden]) ~ .hud-divided:not([hidden]) { border-inline-start:0; }
      #cbt-overlay .hud-bar :is(.hud-timer,.hud-usage-link) { display:none; }
    }
    @container (max-width: 430px) { #cbt-overlay .hud-mini-track { display:none; } }
    @container (max-width: 345px) {
      #cbt-overlay .hud-bar { gap:4px; }
      #cbt-overlay .hud-status-label { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); }
    }
    #cbt-overlay .hud-button { display:inline-flex; align-items:center; justify-content:center; gap:4px; padding:2px 6px;
      min-height:22px; border:1px solid transparent; border-radius:5px; background:transparent; color:inherit;
      font:inherit; cursor:pointer; transition:background-color .14s,color .14s; }
    #cbt-overlay .hud-button:hover, #cbt-overlay .hud-button[aria-pressed="true"] {
      background:var(--color-token-bg-tertiary, ButtonFace); color:var(--color-token-text-primary, CanvasText); }
    #cbt-overlay :is(button,summary,input,select):focus-visible { outline:2px solid var(--color-token-text-link-foreground, LinkText); outline-offset:1px; }
    #cbt-overlay .hud-open { margin-inline-start:auto; }
    #cbt-overlay .hud-open::after { content:""; width:5px; height:5px; margin:0 1px 3px 4px;
      border:solid currentColor; border-width:0 1px 1px 0; transform:rotate(45deg); }
    #cbt-overlay .hud-open[aria-expanded="true"]::after { transform:rotate(225deg); margin-block:3px 0; }
    #cbt-overlay .hud-panel { border:1px solid var(--hud-border);
      border-radius:12px; margin:4px 0; overflow:hidden; background:var(--hud-surface);
      box-shadow:0 4px 12px light-dark(#17233212,#0003); }
    #cbt-overlay .hud-panel:not([hidden]), #cbt-overlay details[open] > .hud-detail { animation:cbt-hud-appear .14s ease-out; }
    #cbt-overlay :is(.hud-tabs,.hud-more-tabs) { display:flex; align-items:center; flex-wrap:wrap; gap:4px; padding:4px 12px 8px;
      border-bottom:1px solid var(--color-token-border-light, ButtonBorder); }
    #cbt-overlay .hud-more-tabs { padding-block:5px; background:var(--hud-inset); }
    #cbt-overlay .hud-tab { flex:none; white-space:nowrap; min-height:28px; padding-inline:8px; gap:5px; color:var(--hud-quiet); }
    #cbt-overlay .hud-more { margin-inline-start:auto; }
    #cbt-overlay :is(.hud-tab[aria-pressed="true"],.hud-more[data-active="true"],.hud-more[aria-expanded="true"]) {
      color:var(--hud-blue); background:color-mix(in srgb,var(--hud-blue) 11%,transparent);
      border-color:color-mix(in srgb,var(--hud-blue) 25%,transparent); }
    #cbt-overlay .hud-body { padding:10px 12px; max-height:min(29vh,286px); overflow:auto; overscroll-behavior:contain; scrollbar-width:thin; }
    #cbt-overlay[data-layout="standard"] .hud-body { max-height:min(33vh,310px); }
    #cbt-overlay[data-layout="advanced"] .hud-body { max-height:min(42vh,420px); }
    #cbt-overlay[data-layout="zen"] .hud-bar > :not(.hud-run,.hud-open) { display:none; }
    #cbt-overlay[data-expanded="true"] .hud-body { height:min(43vh,420px); min-height:90px; max-height:min(48vh,520px); resize:vertical; }
    #cbt-overlay .hud-panel-header { display:flex; align-items:center; gap:8px; min-height:38px; padding:4px 12px; }
    #cbt-overlay .hud-panel-title { display:flex; align-items:center; gap:6px; margin-inline-end:auto; font-weight:650; }
    #cbt-overlay .hud-panel-title .hud-icon { color:var(--hud-violet); }
    #cbt-overlay .hud-panel-header .hud-button { color:var(--hud-quiet); }
    #cbt-overlay .hud-connected { color:var(--hud-green); white-space:nowrap; }
    #cbt-overlay .hud-connected::before { content:""; display:inline-block; width:6px; height:6px; margin-inline-end:5px;
      border-radius:50%; background:currentColor; vertical-align:1px; }
    #cbt-overlay .hud-pet { display:grid; place-items:center; flex:none; width:38px; height:36px; color:var(--hud-accent); }
    #cbt-overlay .hud-pet > svg { width:38px; height:36px; }
    #cbt-overlay .hud-pet-shell { fill:color-mix(in srgb,currentColor 23%,var(--hud-inset)); }
    #cbt-overlay .hud-pet-face { fill:var(--hud-inset); }
    #cbt-overlay .hud-pet-expression { display:none; transform-box:fill-box; transform-origin:center; }
    #cbt-overlay .hud-pet:not([data-tone="green"],[data-tone="amber"],[data-tone="red"]) .hud-pet-normal,
    #cbt-overlay .hud-pet[data-tone="green"] .hud-pet-happy,
    #cbt-overlay .hud-pet[data-tone="amber"] .hud-pet-waiting,
    #cbt-overlay .hud-pet[data-tone="red"] .hud-pet-error { display:inline; }
    #cbt-overlay[data-working="true"]:not([data-waiting="true"]) .hud-pet[data-motion="true"] .hud-pet-normal {
      animation:cbt-hud-blink 6s ease infinite; }
    @keyframes cbt-hud-blink { 0%,92%,100% { transform:scaleY(1) } 96% { transform:scaleY(.25) } }
    #cbt-overlay .hud-hero { display:flex; align-items:center; gap:10px; min-width:0; padding:10px 12px; margin:0 0 10px;
      border:1px solid color-mix(in srgb,var(--hud-accent) 25%,var(--hud-border)); border-radius:8px;
      background:linear-gradient(110deg,color-mix(in srgb,var(--hud-accent) 14%,var(--hud-surface)),
        color-mix(in srgb,var(--hud-accent) 7%,var(--hud-surface)) 90%); }
    #cbt-overlay .hud-hero-mark { display:grid; place-items:center; flex:none; width:38px; height:36px; border-radius:9px;
      color:var(--hud-accent);
      background:color-mix(in srgb,var(--hud-accent) 13%,transparent); }
    #cbt-overlay .hud-pet:not([hidden]) + .hud-hero-mark { display:none; }
    #cbt-overlay .hud-hero-mark .hud-icon { width:18px; height:18px; }
    #cbt-overlay .hud-hero-text { flex:1; display:grid; min-width:0; }
    #cbt-overlay .hud-hero-text strong { font-size:14px; font-weight:650; color:var(--hud-accent); }
    #cbt-overlay .hud-hero-text > .hud-muted { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    #cbt-overlay .hud-hero-side { display:grid; justify-items:end; min-width:0; max-width:38%; font-variant-numeric:tabular-nums; }
    #cbt-overlay .hud-hero-side strong { font-size:15px; }
    #cbt-overlay .hud-model { white-space:nowrap; max-width:100%; overflow:hidden; text-overflow:ellipsis; }
    #cbt-overlay .hud-cards { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:8px; margin:0 0 12px; }
    @container (max-width: 460px) { #cbt-overlay .hud-cards { grid-template-columns:repeat(2,minmax(0,1fr)); } }
    @container (min-width: 900px) {
      #cbt-overlay[data-expanded="true"] .hud-cards { grid-template-columns:repeat(6,minmax(0,1fr)); }
    }
    #cbt-overlay .hud-card { min-width:0; display:grid; align-content:start; gap:3px; padding:10px 12px; border-radius:9px;
      border:1px solid var(--hud-border); background:var(--hud-card-surface); }
    #cbt-overlay .hud-card[data-tone="red"] strong { color:var(--hud-red); }
    #cbt-overlay .hud-context-card { border-color:color-mix(in srgb,var(--hud-accent) 27%,var(--hud-border)); }
    #cbt-overlay .hud-card-value { display:flex; align-items:center; gap:8px; min-width:0; }
    #cbt-overlay .hud-card-value .hud-meter { flex:1; max-width:70px; margin-inline-start:auto; }
    #cbt-overlay .hud-card-label { display:flex; gap:4px; align-items:center; }
    #cbt-overlay .hud-card-label .hud-icon { color:var(--hud-accent); }
    #cbt-overlay .hud-card strong { font-weight:650; font-size:22px; line-height:1.15; font-variant-numeric:tabular-nums; letter-spacing:-.025em; }
    #cbt-overlay .hud-quota-card { margin-bottom:12px; padding:8px 12px 10px; border:1px solid var(--hud-border);
      border-radius:9px; background:var(--hud-card-surface); }
    #cbt-overlay .hud-quota-heading { display:flex; justify-content:flex-start; padding:0; width:100%; font-weight:600; }
    #cbt-overlay .hud-quota-heading .hud-icon:first-child { color:var(--hud-violet); }
    #cbt-overlay .hud-quota-heading .hud-icon:last-child { margin-inline-start:auto; color:var(--hud-quiet); }
    #cbt-overlay .hud-quota-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,110px),1fr)); gap:12px; margin-top:4px; }
    #cbt-overlay .hud-quota-cell { display:grid; gap:2px; }
    #cbt-overlay .hud-quota-cell strong { color:var(--hud-accent); font-size:17px; font-variant-numeric:tabular-nums; }
    #cbt-overlay .hud-quota-cell .hud-meter { width:100%; margin:3px 0 0; }
    #cbt-overlay .hud-last-turn .hud-summary > :first-child::before { content:"▸"; margin-inline-end:6px; color:var(--hud-quiet); }
    #cbt-overlay .hud-last-turn[open] .hud-summary > :first-child::before { content:"▾"; }
    #cbt-overlay .hud-summary { display:flex; align-items:baseline; justify-content:space-between; gap:5px; }
    #cbt-overlay .hud-summary-text { white-space:pre-wrap; overflow-wrap:anywhere; margin:4px 0; }
    #cbt-overlay .hud-history-meter { max-width:45%; height:5px; align-self:center; }
    #cbt-overlay .hud-quota-alert { color:light-dark(#a12b26,#ff9b91); }
    #cbt-overlay .hud-mini.hud-quota-alert { color:var(--hud-accent); box-shadow:inset 0 -1px var(--hud-red); }
    #cbt-overlay .hud-row { display:flex; align-items:baseline; justify-content:space-between; gap:8px; padding:4px 0; }
    #cbt-overlay .hud-row > :first-child { min-width:0; overflow-wrap:anywhere; }
    #cbt-overlay .hud-muted { color:var(--color-token-text-secondary, GrayText); font-size:11px; }
    #cbt-overlay .hud-group { padding:3px 0; border-bottom:1px solid var(--color-token-border-light, ButtonBorder); }
    #cbt-overlay .hud-group:last-child { border-bottom:0; }
    #cbt-overlay .hud-heading { margin:4px 0; font-size:12px; font-weight:620; }
    #cbt-overlay summary { cursor:pointer; overflow-wrap:anywhere; }
    #cbt-overlay .hud-detail { padding:4px 0 4px 12px; }
    #cbt-overlay .hud-code { margin:4px 0 0; padding:6px 8px; max-height:min(16vh,128px); overflow:auto; white-space:pre-wrap; overflow-wrap:anywhere;
      font:11px/1.5 ui-monospace,Menlo,monospace; background:var(--hud-inset); border:1px solid var(--hud-border); border-radius:6px; }
    #cbt-overlay .hud-command { border-inline-start:2px solid var(--hud-blue); }
    #cbt-overlay .hud-code .hud-flag { color:var(--color-token-text-link-foreground, LinkText); }
    #cbt-overlay .hud-code .hud-literal { color:light-dark(#774694,#dca8ee); }
    #cbt-overlay .hud-code .hud-log-error { color:light-dark(#a12b26,#ff9b91); }
    #cbt-overlay .hud-code .hud-log-warn { color:light-dark(#95631b,#f4c477); }
    #cbt-overlay .hud-code .hud-log-ok { color:light-dark(#186447,#7edcaf); }
    #cbt-overlay .hud-controls { display:flex; align-items:center; flex-wrap:wrap; gap:5px; padding:4px 8px;
      border-bottom:1px solid var(--color-token-border-light, ButtonBorder); }
    #cbt-overlay .hud-controls input { flex:1; min-width:90px; width:auto; }
    #cbt-overlay .hud-controls select { color:inherit; font:inherit; background:var(--color-token-bg-primary, Canvas);
      border:1px solid var(--color-token-border-default, ButtonBorder); border-radius:5px; max-width:100%; }
    #cbt-overlay .hud-event { display:flex; align-items:baseline; gap:6px; min-width:0; }
    #cbt-overlay .hud-event::before { content:""; width:6px; height:6px; border-radius:50%; flex:none; align-self:center; background:currentColor; opacity:.5; }
    #cbt-overlay .hud-event[data-state="running"]::before { width:8px; height:8px; box-sizing:border-box;
      background:transparent; border:1px solid currentColor; border-inline-end-color:transparent;
      color:var(--color-token-text-link-foreground, LinkText); opacity:1; animation:cbt-hud-orbit .74s linear infinite; }
    #cbt-overlay .hud-event[data-state="failed"]::before { color:light-dark(#a12b26,#ff9b91); opacity:1; }
    #cbt-overlay .hud-event[data-state="done"]::before { color:light-dark(#186447,#7edcaf); opacity:1; }
    #cbt-overlay .hud-event-label { flex:1; min-width:0; overflow-wrap:anywhere; }
    #cbt-overlay .hud-event .hud-muted { flex:none; font-variant-numeric:tabular-nums; }
    #cbt-overlay .hud-usage { width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums; }
    #cbt-overlay .hud-usage :is(th,td) { font-weight:400; padding:2px 4px; text-align:end; }
    #cbt-overlay .hud-usage th:first-child { text-align:start; }
    #cbt-overlay .hud-usage thead th { font-weight:600; }
    #cbt-overlay .hud-usage tbody tr:first-child { border-bottom:1px solid var(--color-token-border-light, ButtonBorder); }
    #cbt-overlay .hud-setting { display:flex; align-items:center; gap:8px; padding:3px 0; }
    #cbt-overlay .hud-setting input { accent-color:var(--hud-blue); }
    #cbt-overlay .hud-note { width:100%; min-width:0; color:inherit; background:var(--color-token-bg-primary, Canvas);
      border:1px solid var(--color-token-border-default, ButtonBorder); border-radius:5px; padding:3px 5px; font:inherit; }
  `);
  const bar = element("div", "hud-bar");
  const run = element("span", "hud-run");
  const glyph = element("span", "hud-glyph");
  glyph.setAttribute("aria-hidden", "true");
  const status = element("span", "hud-status-label", "Ready");
  status.setAttribute("role", "status");
  run.append(glyph, status);
  const timer = element("span", "hud-metric hud-timer");
  const timerText = element("span");
  timer.append(hudIcon("timer"), timerText);
  timer.title = "Elapsed turn time";
  const tokenCount = button("", "hud-usage-link hud-metric hud-divided");
  const tokenText = element("span");
  tokenCount.append(hudIcon("layers"), tokenText);
  tokenCount.setAttribute("aria-label", "Token breakdown");
  tokenCount.setAttribute("aria-controls", "cbt-inspector");
  tokenCount.setAttribute("aria-expanded", "false");
  function miniMeter(icon, short, className) {
    const control = button("", "hud-metric hud-mini " + className);
    control.setAttribute("aria-controls", "cbt-inspector");
    const track = element("span", "hud-mini-track");
    const fill = element("span", "hud-mini-fill");
    const number = element("span");
    track.setAttribute("aria-hidden", "true");
    track.append(fill);
    control.append(hudIcon(icon));
    if (short) control.append(element("span", "", short));
    control.append(track, number);
    const metric = { control, fill, number, label: "", resetsAt: null };
    const refreshTooltip = () => {
      const reset = quotaCountdown(metric.resetsAt);
      control.title = metric.label + (reset ? " · " + (reset.startsWith("Awaiting") ? reset : "Resets in " + reset) : "");
    };
    control.addEventListener("pointerenter", refreshTooltip);
    control.addEventListener("focus", refreshTooltip);
    control.addEventListener("click", () => chooseSection("usage"));
    metric.refreshTooltip = refreshTooltip;
    return metric;
  }
  const context = miniMeter("brain", "", "hud-context hud-divided");
  const fiveHour = miniMeter("timer", "5h", "hud-quota hud-divided");
  const weekly = miniMeter("calendar", "1w", "hud-quota");
  const repo = element("span", "hud-repo hud-divided");
  const branchName = element("span");
  const worktree = element("span", "hud-worktree");
  const repoSeparator = element("span", "hud-repo-separator", " · ");
  const worktreeName = element("span");
  worktree.append(repoSeparator, worktreeName);
  repo.append(hudIcon("branch"), branchName, worktree);
  const open = button("", "hud-button hud-open");
  open.append(element("span", "hud-open-label", "Inspect"));
  open.title = "Inspect";
  open.setAttribute("aria-label", "Inspect");
  open.setAttribute("aria-controls", "cbt-inspector");
  open.setAttribute("aria-expanded", "false");
  bar.append(run, timer, tokenCount, context.control, fiveHour.control, weekly.control, repo, open);
  const panel = element("div", "hud-panel");
  panel.id = "cbt-inspector";
  panel.hidden = true;
  const panelHead = element("div", "hud-panel-header");
  const panelTitle = element("strong", "hud-panel-title");
  panelTitle.append(hudIcon("pulse"), document.createTextNode("Command Center"));
  const connected = element("span", "hud-connected hud-muted", "Connected");
  connected.hidden = true;
  const pet = element("span", "hud-pet");
  pet.setAttribute("aria-hidden", "true");
  pet.title = "Byte, the inspector pet";
  const robot = svgElement("svg", { viewBox: "0 0 42 40", focusable: "false" });
  robot.append(
    svgElement("path", { d: "M21 5v6M4 19v9m34-9v9", fill: "none", stroke: "currentColor", "stroke-width": "2.2", "stroke-linecap": "round" }),
    svgElement("circle", { cx: "21", cy: "5", r: "2.25", fill: "currentColor" }),
    svgElement("rect", { class: "hud-pet-shell", x: "6", y: "12", width: "30", height: "23", rx: "8", stroke: "currentColor", "stroke-width": "1.2" }),
    svgElement("rect", { class: "hud-pet-face", x: "10", y: "16", width: "22", height: "14", rx: "5.5" }),
  );
  for (const [expression, path] of [
    ["normal", "M16 21v3m10-3v3"],
    ["happy", "M14 24q2-5 5 0m4 0q3-5 5 0m-9 8q2 2 4 0"],
    ["waiting", "M15 22h3m7 0h3m-8 5h2"],
    ["error", "m14 21 4 2m6 0 4-2m-9 6q2-2 4 0"],
  ]) robot.append(svgElement("path", { class: "hud-pet-expression hud-pet-" + expression, d: path, fill: "none",
    stroke: "currentColor", "stroke-width": "1.7", "stroke-linecap": "round" }));
  pet.append(robot);
  const expand = button("", "hud-button");
  expand.append(hudIcon("expand"));
  expand.title = "Expand inspector";
  expand.setAttribute("aria-label", expand.title);
  expand.setAttribute("aria-pressed", "false");
  const settingsShortcut = button("", "hud-button");
  settingsShortcut.append(hudIcon("settings"));
  settingsShortcut.title = "Inspector settings";
  settingsShortcut.setAttribute("aria-label", settingsShortcut.title);
  panelHead.append(panelTitle, connected, expand, settingsShortcut);
  const tabs = element("div", "hud-tabs");
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", "Inspector views");
  const more = button("", "hud-button hud-tab hud-more");
  more.append(hudIcon("more"), document.createTextNode("More"));
  more.setAttribute("aria-controls", "cbt-more-tabs");
  more.setAttribute("aria-expanded", "false");
  const moreTabs = element("div", "hud-more-tabs");
  moreTabs.id = "cbt-more-tabs";
  moreTabs.hidden = true;
  moreTabs.setAttribute("role", "group");
  moreTabs.setAttribute("aria-label", "Additional inspector views");
  const filters = element("div", "hud-controls");
  const search = element("input", "hud-note");
  search.type = "search";
  search.placeholder = "Search activity";
  search.setAttribute("aria-label", "Search activity");
  const kindFilter = element("select");
  kindFilter.setAttribute("aria-label", "Activity type");
  const statusFilter = element("select");
  statusFilter.setAttribute("aria-label", "Activity status");
  for (const [select, choices] of [
    [kindFilter, [["", "All types"], ["Shell", "Shell"], ["File", "Files"], ["Tool", "Tools"], ["Agent", "Subagents"], ["Session", "Lifecycle"]]],
    [statusFilter, [["", "All states"], ["running", "Running"], ["done", "Completed"], ["failed", "Failed"], ["bookmarked", "Bookmarked"]]],
  ]) {
    for (const [value, label] of choices) {
      const option = element("option", "", label);
      option.value = value;
      select.append(option);
    }
  }
  const followButton = button("Follow", "hud-button");
  followButton.setAttribute("aria-pressed", "false");
  const replayButton = button("Replay", "hud-button");
  replayButton.setAttribute("aria-pressed", "false");
  const replay = element("input");
  replay.type = "range";
  replay.min = "1";
  replay.hidden = true;
  replay.setAttribute("aria-label", "Replay retained activity through event");
  filters.append(search, kindFilter, statusFilter, followButton, replayButton, replay);
  const body = element("div", "hud-body");
  panel.append(panelHead, tabs, moreTabs, filters, body);
  root.append(style, bar, panel);

  const settings = readSetting();
  if (!settings.compactMetricsRestored) {
    settings.compactMetricsRestored = true;
    settings.timer = true;
    settings.tokens = true;
    saveSetting();
  }
  const center = commandCenterPanels({ element, button, hudIcon, executionPresentation, contextTone, quotaTone, row, hint,
    codeBlock, elapsed, duration, body, pet, model: () => model, executionState: () => status.textContent,
    quotas: () => displayedQuotas(currentQuota()), showUsage: () => chooseSection("usage") });
  const options = [
    ["status", "Working indicator"], ["timer", "Elapsed time"], ["tokens", "Token consumption"],
    ["context", "Context meter"], ["quota5h", "5-hour quota"], ["quotaWeek", "Weekly quota"],
    ["branch", "Git branch"], ["worktree", "Worktree"],
    ["terminal", "Terminal output"], ["activity", "Execution activity"], ["plugins", "Plugins and skills"],
    ["agents", "Subagents"], ["notes", "Notes"],
  ];
  const sections = [
    ["overview", "Overview", "dashboard"], ["activity", "Activity", "pulse"], ["terminal", "Terminal", "terminal"],
    ["agents", "Subagents", "agent"], ["files", "Files", "folder"], ["usage", "Usage", "usage"],
    ["plugins", "Plugins & skills", "plug", true], ["history", "History", "clock", true], ["health", "Health", "pulse", true],
    ["notes", "Notes", "notes", true], ["settings", "Settings", "settings", true],
  ];
  const tabButtons = new Map();
  let selected = "overview";
  let model = {};
  let composer;
  let footer;
  let timerHandle;
  let seenRunning;
  let displayedActive = false;
  let nextFrame;
  let renderedPanel = "";
  let isDisposed = false;
  let clockStart = null;
  let recordedDuration = null;
  let follow = false;
  let savedBookmarks = [];
  try {
    const stored = JSON.parse(localStorage.getItem("codex-hud-bookmarks"));
    if (Array.isArray(stored)) savedBookmarks = stored.filter(value => typeof value === "string").slice(-120);
  } catch { /* optional setting */ }
  const bookmarks = new Set(savedBookmarks);
  const eventKey = event => (model.noteKey ?? "") + ":" + (event.id ?? event.time + ":" + event.label);
  function saveSetting() {
    try { localStorage.setItem("codex-hud-elements", JSON.stringify(settings)); } catch { /* optional setting */ }
  }

  const enabled = key => settings[key] !== false;
  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }
  const noteOperation = payload => {
    if (model.noteKey && typeof window.cbtNote === "function") {
      window.cbtNote(JSON.stringify({ ...payload, key: model.noteKey }));
    }
  };

  function row(label, value) {
    const node = element("div", "hud-row");
    node.append(element("span", "", label), element("span", "hud-muted", value));
    return node;
  }

  function hint(text) { return element("p", "hud-muted", text); }

  function pluginFor(id) {
    if (!id) return null;
    const plugins = model.plugins ?? [];
    const exact = plugins.find(plugin => plugin.id === id);
    if (exact) return exact;
    if (id.includes("@")) return null;
    const normalize = value => value.toLowerCase().replace(/^mcp__codex_apps__/, "").replace(/[^a-z\d]/g, "");
    const aliases = plugins.filter(plugin => [plugin.name, plugin.id.split("@")[0]].some(value => normalize(value) === normalize(id)));
    return aliases.length === 1 ? aliases[0] : null;
  }

  function eventState(event) {
    if ((Number.isInteger(event.exitCode) && event.exitCode !== 0) || /fail|error|abort|denied|declined/i.test(event.status)) return "failed";
    if (event.status === "Running") return "running";
    return /unconfirmed|recorded/i.test(event.status) ? "recorded" : "done";
  }

  function duration(ms) {
    if (!Number.isFinite(ms)) return "";
    if (ms < 1000) return Math.round(ms) + " ms";
    return ms < 60000 ? Number((ms / 1000).toFixed(2)) + "s" : elapsed(ms);
  }

  function codeBlock(text, command = false) {
    const pre = element("pre", command ? "hud-code hud-command" : "hud-code");
    if (command) {
      const tokens = /"[^"\n]*"|'[^'\n]*'|(?:^|(?<=\s))--?[a-z][\w-]*/gi;
      let offset = 0;
      for (const match of text.matchAll(tokens)) {
        pre.append(document.createTextNode(text.slice(offset, match.index)),
          element("span", match[0].startsWith("-") ? "hud-flag" : "hud-literal", match[0]));
        offset = match.index + match[0].length;
      }
      pre.append(document.createTextNode(text.slice(offset)));
      return pre;
    }
    for (const [index, line] of text.split("\n").entries()) {
      if (index) pre.append(document.createTextNode("\n"));
      const match = line.match(/^\s*(ERROR|FAIL(?:ED)?|FATAL|WARN(?:ING)?|PASS(?:ED)?|SUCCESS)\b[: ]*/i);
      if (!match) pre.append(document.createTextNode(line));
      else {
        const type = /warn/i.test(match[1]) ? "warn" : /pass|success/i.test(match[1]) ? "ok" : "error";
        pre.append(element("span", "hud-log-" + type, match[0]), document.createTextNode(line.slice(match[0].length)));
      }
    }
    return pre;
  }

  function logPanel(kind, expanded) {
    const allEvents = model.activity?.events ?? [];
    const events = replay.hidden ? allEvents : allEvents.slice(0, Number(replay.value));
    const query = search.value.trim().toLowerCase();
    const shown = events.filter(event =>
      (kind === "terminal" ? event.kind === "Shell" : !kindFilter.value || event.kind === kindFilter.value) &&
      (!statusFilter.value || (statusFilter.value === "bookmarked" ? bookmarks.has(eventKey(event)) : eventState(event) === statusFilter.value)) &&
      (!query || [event.label, event.command, event.output, event.error, event.path, event.cwd, pluginFor(event.pluginId)?.name]
        .some(value => value?.toLowerCase().includes(query))));
    if (!shown.length) {
      body.append(hint(events.length && (query || statusFilter.value || kind === "activity" && kindFilter.value) ? "No matching activity."
        : kind === "terminal" ? "No shell commands recorded." : "No execution events recorded."));
      return;
    }
    for (const event of shown.slice().reverse()) {
      const state = eventState(event);
      const meta = [clock(event.time), event.status, duration(event.durationMs),
        Number.isInteger(event.exitCode) ? "exit " + event.exitCode : ""].filter(Boolean).join(" · ");
      const plugin = pluginFor(event.pluginId);
      const badge = state === "running" ? "Running" : state === "failed" ? "Failed"
        : state === "recorded" ? event.status : duration(event.durationMs) || "Done";
      const hasDetail = Boolean(event.command || event.output || event.error || event.path || meta);
      const entry = element(hasDetail ? "details" : "div", "hud-group");
      const heading = element(hasDetail ? "summary" : "div", "hud-event");
      heading.dataset.state = state;
      heading.append(element("span", "hud-event-label", event.label),
        element("span", "hud-muted", plugin ? plugin.name + " · " + badge : badge));
      entry.append(heading);
      if (hasDetail) {
        entry.dataset.event = event.id ?? (event.kind + ":" + event.time + ":" + event.label);
        entry.open = expanded.has(entry.dataset.event);
        const showDetails = () => {
          if (!entry.open || entry.childElementCount > 1) return;
          const detail = element("div", "hud-detail");
          detail.append(element("div", "hud-muted", meta));
          if (event.path) detail.append(element("div", "hud-muted", event.path));
          if (event.cwd) detail.append(row("Working directory", event.cwd));
          if (event.server) detail.append(row("Tool server", event.server));
          if (event.command) detail.append(codeBlock("$ " + event.command, true), center.copy(event.command, "Copy command"));
          if (enabled("terminal") && event.output) detail.append(codeBlock(event.output));
          if (enabled("terminal") && event.error) detail.append(element("div", "hud-muted", "Standard error"), codeBlock(event.error));
          if (enabled("terminal") && (event.output || event.error)) {
            detail.append(center.copy([event.output, event.error].filter(Boolean).join("\n"), "Copy output"));
          }
          if (event.arguments) detail.append(element("div", "hud-muted", "Recorded arguments"), codeBlock(event.arguments));
          if (event.result) detail.append(element("div", "hud-muted", "Recorded result"), codeBlock(event.result));
          const key = eventKey(event);
          const mark = button(bookmarks.has(key) ? "Remove bookmark" : "Bookmark", "hud-button");
          mark.addEventListener("click", () => {
            if (bookmarks.has(key)) bookmarks.delete(key);
            else {
              if (bookmarks.size >= 120) bookmarks.delete(bookmarks.values().next().value);
              bookmarks.add(key);
            }
            try { localStorage.setItem("codex-hud-bookmarks", JSON.stringify([...bookmarks])); } catch { /* optional setting */ }
            mark.textContent = bookmarks.has(key) ? "Remove bookmark" : "Bookmark";
            if (statusFilter.value === "bookmarked") { renderedPanel = ""; renderPanel(); }
          });
          detail.append(mark);
          if (event.truncated) detail.append(hint("Long details are limited to a recent excerpt."));
          entry.append(detail);
        };
        entry.addEventListener("toggle", showDetails);
        showDetails();
      }
      body.append(entry);
    }
  }

  function pluginsPanel() {
    const activities = model.activity ?? {};
    const resolve = id => pluginFor(id)?.id ?? id;
    const available = new Set((activities.availableSkills ?? []).map(skillPlugin).filter(Boolean).map(resolve));
    const disabled = new Set((activities.disabledPlugins ?? []).map(resolve));
    const uses = new Map();
    for (const use of activities.pluginUses ?? []) {
      const id = resolve(use.id);
      const previous = uses.get(id) ?? { calls: 0, invocations: 0, reads: 0, measuredMs: 0, measuredCalls: 0, failures: 0 };
      uses.set(id, Object.fromEntries(Object.entries(previous).map(([key, count]) => [key, count + (use[key] ?? 0)])));
    }
    const pending = new Set((activities.pending ?? []).map(item => item.pluginId).filter(Boolean).map(resolve));
    const names = new Map((model.plugins ?? []).map(plugin => [plugin.id, plugin]));
    for (const id of new Set([...available, ...uses.keys(), ...pending])) {
      if (!names.has(id)) names.set(id, { id, name: id.split("@")[0], enabled: null });
    }
    const skillUses = activities.skillUses ?? [];
    if (!names.size) body.append(hint("No local plugin inventory available."));
    else {
      const entries = [...names.values()].sort((a, b) => a.name.localeCompare(b.name));
      const groups = [
        ["Running now", entries.filter(plugin => pending.has(plugin.id))],
        ["Activity in this chat", entries.filter(plugin => !pending.has(plugin.id) && uses.has(plugin.id))],
        ["Installed or available · no observed activity", entries.filter(plugin => !pending.has(plugin.id) && !uses.has(plugin.id))],
      ];
      for (const [heading, items] of groups) {
        if (!items.length) continue;
        body.append(element("h3", "hud-heading", heading));
        for (const plugin of items) {
        const use = uses.get(plugin.id);
        const state = disabled.has(plugin.id) ? "Disabled in this turn"
          : plugin.enabled === false ? "Disabled"
          : plugin.enabled === true ? "Enabled locally"
          : available.has(plugin.id) ? "Available in this chat"
          : plugin.cached ? "Installed cache · enablement unknown" : "Observed in this chat";
        const activity = pending.has(plugin.id) ? "Running"
          : use ? [use.calls && use.calls + " calls", use.invocations && use.invocations + " invocations",
            use.reads && use.reads + " skill reads"].filter(Boolean).join(" · ")
          : "No activity observed";
        const detail = element("details", "hud-group");
        detail.dataset.event = "plugin:" + plugin.id;
        detail.open = root.__hudExpanded.has(detail.dataset.event);
        detail.append(element("summary", "", plugin.name + " · " + activity),
          element("div", "hud-muted hud-detail", [state, plugin.version].filter(Boolean).join(" · ")));
        if (use?.measuredCalls) detail.append(row("Recorded call time · summed", duration(use.measuredMs) + " across " + use.measuredCalls + " calls"));
        if (use?.calls) detail.append(row("Recorded failures", use.failures + " / " + use.calls));
        const records = new Map(skillUses.filter(skill => skill.pluginId && resolve(skill.pluginId) === plugin.id).map(skill => [skill.name, skill]));
        for (const name of plugin.skills ?? []) if (!records.has(name)) records.set(name, null);
        for (const [name, skill] of records) {
          const detailText = skill ? [
            skill.reads && skill.reads + " reads", skill.invocations && skill.invocations + " invocations",
            skill.lastAt && clock(skill.lastAt), elapsed(skill.durationMs),
          ].filter(Boolean).join(" · ") : "No activity observed";
          detail.append(row(name.replace(/[-_]/g, " "), detailText));
        }
        body.append(detail);
        }
      }
    }
    const local = skillUses.filter(skill => !skill.pluginId);
    if (local.length) {
      body.append(element("h3", "hud-heading", "Local skills"));
      for (const skill of local) body.append(row(skill.name,
        [skill.reads && skill.reads + " reads", skill.invocations && skill.invocations + " invocations", elapsed(skill.durationMs)].filter(Boolean).join(" · ")));
    }
    const sameName = new Map();
    for (const plugin of names.values()) {
      for (const skill of plugin.skills ?? []) {
        const owners = sameName.get(skill) ?? new Set();
        owners.add(plugin.name);
        sameName.set(skill, owners);
      }
    }
    const shared = [...sameName].filter(([, owners]) => owners.size > 1).slice(0, 16);
    if (shared.length) {
      const overlaps = element("details", "hud-group");
      overlaps.append(element("summary", "", "Overlapping skill names"));
      for (const [skill, owners] of shared) overlaps.append(row(skill, [...owners].join(", ")));
      body.append(overlaps);
    }
  }

  function currentQuota() {
    const local = model.activity?.usage?.quota;
    const account = model.accountUsage;
    return !account || local?.ts && (!account.ts || local.ts >= account.ts) ? local : account;
  }

  function usagePanel() {
    const data = model.activity?.usage;
    const turn = data?.turn;
    const format = value => Number.isSafeInteger(value) ? exactNumber.format(value) : "—";
    const metrics = [
      ["Total tokens", "total"], ["Input", "input"], ["Cached input · included in input", "cached"],
      ["Uncached input", "uncached"],
      ["Output", "output"], ["Reasoning · included in output", "reasoning"],
    ];
    const table = element("table", "hud-usage");
    table.setAttribute("aria-label", "Token breakdown");
    const header = element("tr");
    for (const heading of ["Usage", turn?.closed ? "Last turn" : "Current turn", "Conversation"]) {
      const cell = element("th", "", heading);
      cell.scope = "col";
      header.append(cell);
    }
    const head = element("thead");
    head.append(header);
    const columns = element("tbody");
    function addMetric(name, thisTurn, conversation) {
      const line = element("tr");
      const title = element("th", "", name);
      title.scope = "row";
      line.append(title, element("td", "", format(thisTurn)), element("td", "", format(conversation)));
      columns.append(line);
    }
    function tokenPart(sample, key) {
      if (key !== "uncached") return sample?.[key];
      return Number.isSafeInteger(sample?.input) && Number.isSafeInteger(sample?.cached) && sample.cached <= sample.input
        ? sample.input - sample.cached : null;
    }
    for (const [label, key] of metrics) addMetric(label, tokenPart(turn?.tokens, key), tokenPart(data?.conversation, key));
    const usage = (model.activity?.pluginUses ?? []).reduce((sum, plugin) => sum + plugin.calls, 0);
    const skills = model.activity?.skillUses ?? [];
    addMetric("Plugin tool calls", turn?.pluginCalls, usage);
    addMetric("Skill invocations", turn?.skillInvocations, skills.reduce((sum, skill) => sum + skill.invocations, 0));
    addMetric("Skill file reads", turn?.skillReads, skills.reduce((sum, skill) => sum + skill.reads, 0));
    table.append(head, columns);
    body.append(table, hint("The cumulative conversation total includes cached input across model requests."));
    const conversation = data?.conversation;
    if (conversation?.input > 0 && Number.isSafeInteger(conversation.cached) && conversation.cached <= conversation.input) {
      body.append(row("Conversation cache hit rate", (100 * conversation.cached / conversation.input).toFixed(1) + "%"));
    }
    if (Number.isFinite(model.tokens?.pct)) body.append(row("Context window", Math.round(model.tokens.pct) + "% used"));
    if (Number.isSafeInteger(model.activity?.compactions)) body.append(row("Compactions in retained log", exactNumber.format(model.activity.compactions)));
    if (model.historyLimited) body.append(hint("Invocation counts cover the retained session history."));
    const sample = currentQuota();
    const territory = sample?.limits?.filter(limit => [300, 10080].includes(limit.winMin)) ?? [];
    if (!territory.length) return;
    body.append(element("h3", "hud-heading", "Account quota"));
    const percent = value => Number(value.toFixed(2)) + "%";
    for (const limit of territory) {
      body.append(row(limit.winMin === 300 ? "5-hour window" : "Weekly window",
        percent(limit.pct) + " used · " + percent(Math.max(0, 100 - limit.pct)) + " remaining"));
      const delta = turn?.quota?.find(change => change.minutes === limit.winMin && change.resetsAt === limit.resetsAt);
      if (delta) body.append(row(turn.closed ? "Last turn window change" : "This turn window change", "+" + delta.points + " pp"));
      if (Number.isFinite(limit.resetsAt)) {
        const resetAt = limit.resetsAt * 1000;
        const reset = quotaCountdown(limit.resetsAt);
        body.append(row("Reset · " + new Date(resetAt).toLocaleString(), reset));
      }
    }
    body.append(hint("Quota changes are account-wide and can include activity from other sessions."));
  }

  function agentPanel() {
    const agents = model.agents ?? [];
    if (!agents.length) body.append(hint("No subagents are recorded for this chat."));
    for (const agent of agents) {
      const name = agent.name || agent.role || "Subagent " + agent.id.slice(0, 8);
      const state = agent.working ? "Last recorded running"
        : Number.isFinite(agent.lastDurationMs) ? "Last turn ended · " + elapsed(agent.lastDurationMs)
        : agent.status === "open" ? "Spawn recorded" : agent.status;
      body.append(row(name, state));
    }
  }

  function notesPanel() {
    if (!model.noteKey) { body.append(hint("Open a saved chat to add notes.")); return; }
    for (const note of model.notes ?? []) {
      const line = element("div", "hud-row");
      const done = element("input");
      done.type = "checkbox";
      done.checked = note.done;
      done.setAttribute("aria-label", "Mark note done");
      done.addEventListener("change", () => noteOperation({ op: "update", id: note.id, done: done.checked }));
      const text = element("input", "hud-note");
      text.value = note.text;
      text.maxLength = 500;
      text.setAttribute("aria-label", "Note");
      text.addEventListener("change", () => noteOperation({ op: "update", id: note.id, text: text.value }));
      const del = button("Remove", "hud-button");
      del.addEventListener("click", () => noteOperation({ op: "remove", id: note.id }));
      line.append(done, text, del);
      body.append(line);
    }
    const noteForm = element("form", "hud-row");
    const note = element("input", "hud-note");
    note.placeholder = "New note";
    note.setAttribute("aria-label", "New note");
    note.maxLength = 500;
    const add = button("Add", "hud-button");
    add.type = "submit";
    noteForm.append(note, add);
    noteForm.addEventListener("submit", event => {
      event.preventDefault();
      if (!note.value.trim()) return;
      noteOperation({ op: "add", text: note.value.trim() });
      note.value = "";
    });
    body.append(noteForm);
  }

  function settingsPanel() {
    const layout = element("select");
    layout.setAttribute("aria-label", "HUD layout");
    for (const [value, label] of [["compact", "Compact"], ["standard", "Standard"], ["advanced", "Advanced"], ["zen", "Zen"]]) {
      const option = element("option", "", label);
      option.value = value;
      layout.append(option);
    }
    layout.value = settings.layout ?? "compact";
    layout.addEventListener("change", () => { settings.layout = layout.value; saveSetting(); renderBar(); });
    const layoutRow = row("Layout", "");
    layoutRow.append(layout);
    body.append(layoutRow);
    const quotaAlert = element("select");
    quotaAlert.setAttribute("aria-label", "Quota warning threshold");
    for (const limit of [0, 50, 75, 90]) {
      const option = element("option", "", limit ? limit + "% used" : "Off");
      option.value = String(limit);
      quotaAlert.append(option);
    }
    quotaAlert.value = String(settings.quotaAlert ?? 0);
    quotaAlert.addEventListener("change", () => { settings.quotaAlert = Number(quotaAlert.value); saveSetting(); renderBar(); });
    const quotaRow = row("Quota warning", "");
    quotaRow.append(quotaAlert);
    const petMode = element("select");
    petMode.setAttribute("aria-label", "Byte appearance");
    for (const [value, label] of [["animated", "Animated"], ["static", "Static"], ["off", "Off"]]) {
      const option = element("option", "", label);
      option.value = value;
      petMode.append(option);
    }
    petMode.value = !enabled("pet") ? "off" : enabled("petMotion") ? "animated" : "static";
    petMode.addEventListener("change", () => {
      settings.pet = petMode.value !== "off";
      settings.petMotion = petMode.value === "animated";
      saveSetting();
      renderBar();
    });
    const petRow = row("Byte", "");
    petRow.append(petMode);
    body.append(quotaRow, petRow, hint("⌃⇧I toggles Inspect. Expand gives the panel a resizable height."));
    for (const [key, label] of options) {
      const line = element("label", "hud-setting");
      const toggle = element("input");
      toggle.type = "checkbox";
      toggle.checked = enabled(key);
      toggle.addEventListener("change", () => {
        settings[key] = toggle.checked;
        saveSetting();
        updateTabs();
        renderBar();
      });
      line.append(toggle, document.createTextNode(label));
      body.append(line);
    }
    center.profiles();
  }

  function updateTabs() {
    if (selected !== "settings" && !enabled(selected)) selected = "settings";
    for (const [key, control] of tabButtons) {
      control.hidden = key !== "settings" && !enabled(key);
      control.setAttribute("aria-pressed", String(key === selected));
    }
    filters.hidden = selected !== "activity" && selected !== "terminal";
    kindFilter.hidden = selected === "terminal";
    tokenCount.setAttribute("aria-expanded", String(!panel.hidden && selected === "usage"));
    const activeTab = tabButtons.get(selected);
    const overflowSelected = activeTab?.parentElement === moreTabs;
    more.dataset.active = String(overflowSelected);
    more.setAttribute("aria-label", overflowSelected ? "More views · " + activeTab.getAttribute("aria-label") : "More views");
  }

  function renderPanel() {
    if (isDisposed || panel.hidden || selected === "settings" && renderedPanel === "settings") return;
    let content;
    switch (selected) {
      case "activity": case "terminal":
        content = [model.activity?.revision, kindFilter.value, statusFilter.value, search.value, replay.hidden ? null : replay.value]; break;
      case "usage":
        content = [model.activity?.usage, currentQuota(), model.activity?.pluginUses, model.activity?.skillUses,
          Math.floor(Date.now() / 60000)]; break;
      case "overview":
        content = [model.activity?.revision, model.activity?.plan, model.activity?.turnReport, model.execution,
          status.textContent, model.agents, model.tokens, model.activeChats, currentQuota()]; break;
      case "files":
        content = [model.activity?.revision, model.repository, model.branch, model.worktreePath]; break;
      case "history": content = model.history; break;
      case "health": content = [model.metrics, model.debugger, model.activity?.context, model.sourceAvailable]; break;
      case "plugins": content = [model.plugins, model.activity?.skillUses, model.activity?.pluginUses,
        model.activity?.availableSkills, model.activity?.disabledPlugins, model.activity?.pending]; break;
      case "agents": content = model.agents; break;
      case "notes": content = [model.noteKey, model.notes]; break;
      default: content = null;
    }
    const signature = selected === "settings" ? "settings" : JSON.stringify([selected, model.noteKey, content, model.historyLimited]);
    if (signature === renderedPanel) return;
    if (selected === "notes" && body.contains(document.activeElement) && document.activeElement.tagName === "INPUT"
        && renderedPanel.startsWith('["notes"')) return;
    renderedPanel = signature;
    root.__hudExpanded = new Set([...body.querySelectorAll("details[open]")].map(item => item.dataset.event));
    const scrollTop = body.scrollTop;
    body.replaceChildren();
    if (selected === "activity" || selected === "terminal") logPanel(selected, root.__hudExpanded);
    else if (selected === "overview") center.overview();
    else if (selected === "files") center.files();
    else if (selected === "history") center.history();
    else if (selected === "health") center.health();
    else if (selected === "plugins") pluginsPanel();
    else if (selected === "agents") center.agents();
    else if (selected === "usage") usagePanel();
    else if (selected === "notes") notesPanel();
    else settingsPanel();
    if (model.historyLimited && ["activity", "terminal", "plugins"].includes(selected)) {
      body.append(hint("Activity counts cover recent records from this session log."));
    }
    for (const item of body.querySelectorAll("details[data-event]")) {
      if (root.__hudExpanded.has(item.dataset.event)) item.open = true;
    }
    body.scrollTop = follow && ["activity", "terminal"].includes(selected) ? 0 : scrollTop;
  }
  body.addEventListener("focusout", () => requestAnimationFrame(renderPanel));
  search.addEventListener("input", renderPanel);
  kindFilter.addEventListener("change", renderPanel);
  statusFilter.addEventListener("change", renderPanel);
  replay.addEventListener("input", renderPanel);
  replayButton.addEventListener("click", () => {
    replay.hidden = !replay.hidden;
    replay.max = String(Math.max(1, model.activity?.events?.length ?? 0));
    replay.value = replay.max;
    replayButton.textContent = replay.hidden ? "Replay" : "End replay";
    replayButton.setAttribute("aria-pressed", String(!replay.hidden));
    if (!replay.hidden) replay.focus();
    renderPanel();
  });
  followButton.addEventListener("click", () => {
    follow = !follow;
    followButton.textContent = follow ? "Pause scrolling" : "Follow";
    followButton.setAttribute("aria-pressed", String(follow));
    if (follow) body.scrollTop = 0;
  });
  expand.addEventListener("click", () => {
    const expanded = root.dataset.expanded !== "true";
    root.dataset.expanded = String(expanded);
    expand.setAttribute("aria-pressed", String(expanded));
    expand.title = expanded ? "Restore compact inspector" : "Expand inspector";
    expand.setAttribute("aria-label", expand.title);
    expand.replaceChildren(hudIcon(expanded ? "collapse" : "expand"));
    if (!expanded) body.style.height = "";
  });

  function signalSection() {
    if (typeof window.cbtNotify === "function") window.cbtNotify("cbt:section:" + (panel.hidden ? "closed" : selected));
  }

  function setMore(expanded) {
    moreTabs.hidden = !expanded;
    more.setAttribute("aria-expanded", String(expanded));
  }
  function chooseSection(key) {
    selected = key;
    setMore(false);
    setOpen(true);
  }
  more.addEventListener("click", () => setMore(moreTabs.hidden));
  settingsShortcut.addEventListener("click", () => chooseSection("settings"));
  for (const [key, label, symbol, overflow] of sections) {
    const control = button("", "hud-button hud-tab");
    control.append(hudIcon(symbol), document.createTextNode(label));
    control.setAttribute("aria-label", label);
    control.addEventListener("click", () => {
      chooseSection(key);
      if (overflow) more.focus();
    });
    tabButtons.set(key, control);
    (overflow ? moreTabs : tabs).append(control);
  }
  tabs.append(more);
  function setOpen(expanded) {
    panel.hidden = !expanded;
    open.setAttribute("aria-expanded", String(expanded));
    if (!expanded) setMore(false);
    updateTabs();
    if (expanded) renderPanel();
    signalSection();
  }
  open.addEventListener("click", () => setOpen(panel.hidden));
  tokenCount.addEventListener("click", () => {
    if (!panel.hidden && selected === "usage") { setOpen(false); return; }
    chooseSection("usage");
  });
  root.addEventListener("keydown", event => {
    if (event.key === "Escape" && !panel.hidden) {
      event.stopPropagation();
      if (!moreTabs.hidden) { setMore(false); more.focus(); }
      else { setOpen(false); open.focus(); }
    }
  });
  const keyboard = event => {
    if (!root.isConnected || !event.ctrlKey || !event.shiftKey || event.metaKey || event.altKey ||
        event.key.toLowerCase() !== "i") return;
    event.preventDefault();
    setOpen(panel.hidden);
    open.focus();
  };
  window.addEventListener("keydown", keyboard);

  function renderClock() {
    const time = displayedActive ? Date.now() - clockStart : recordedDuration;
    const value = elapsed(time);
    setText(timerText, value);
    timer.hidden = !enabled("timer") || !value;
  }

  function syncClock() {
    const needsClock = displayedActive && root.isConnected && !document.hidden && enabled("timer");
    if (needsClock && !timerHandle) timerHandle = setInterval(renderClock, 1000);
    if (!needsClock && timerHandle) { clearInterval(timerHandle); timerHandle = null; }
    renderClock();
  }
  document.addEventListener("visibilitychange", syncClock);

  function paintMini(metric, value, tone, label, resetsAt = null) {
    metric.control.hidden = !Number.isFinite(value);
    if (metric.control.hidden) return;
    setText(metric.number, Math.round(value) + "%");
    metric.control.dataset.tone = tone;
    metric.fill.style.setProperty("--hud-fill", value + "%");
    if (metric.label !== label || metric.resetsAt !== resetsAt) {
      metric.label = label;
      metric.resetsAt = resetsAt;
      metric.control.setAttribute("aria-label", label);
      metric.refreshTooltip();
    }
  }

  function renderBar() {
    const activity = model.activity;
    connected.hidden = model.health !== "healthy" || !model.sourceAvailable;
    const active = Boolean(activity?.working) || Boolean(footer?.querySelector(
      'button[aria-label="Stop"], button[aria-label="Stop generation"]'
    ));
    if (active && !displayedActive) seenRunning = Date.now();
    if (root.dataset.working !== String(active)) root.dataset.working = String(active);
    displayedActive = active;
    const pending = active ? activity?.pending?.at(-1) : null;
    const label = pending?.label ? pending.label.replace(/^.*__/, "") : "";
    const execution = model.execution;
    setText(status, active ? execution?.state === "Ready" || execution?.state === "Completed" ? "Working"
      : execution?.state || "Working" : execution?.state || "Ready");
    run.title = [status.textContent, execution?.label || label].filter(Boolean).join(" · ");
    const [tone, mark] = executionPresentation[status.textContent] ?? executionPresentation.Ready;
    const symbol = tone !== "neutral" && (!active || status.textContent === "Waiting") ? mark : "";
    if (symbol !== (glyph.dataset.symbol ?? "")) {
      if (symbol) {
        glyph.dataset.symbol = symbol;
        glyph.replaceChildren(hudIcon(symbol));
      } else {
        delete glyph.dataset.symbol;
        glyph.replaceChildren();
      }
    }
    if (run.dataset.tone !== tone) run.dataset.tone = tone;
    if (pet.dataset.tone !== tone) pet.dataset.tone = tone;
    pet.hidden = !enabled("pet");
    const petMotion = String(enabled("petMotion"));
    if (pet.dataset.motion !== petMotion) pet.dataset.motion = petMotion;
    const waiting = String(status.textContent === "Waiting");
    if (root.dataset.waiting !== waiting) root.dataset.waiting = waiting;
    root.dataset.layout = ["standard", "advanced", "zen"].includes(settings.layout) ? settings.layout : "compact";
    run.hidden = !enabled("status");
    clockStart = activity?.working?.startedAt ?? seenRunning;
    recordedDuration = activity?.lastDurationMs;
    syncClock();
    const total = activity?.usage?.conversation?.total ?? model.tokens?.cumulative;
    tokenCount.hidden = !enabled("tokens") || !Number.isFinite(total);
    setText(tokenText, tokenCount.hidden ? "" : compactNumber.format(total).replace(/K$/, "k"));
    const tokenLabel = tokenCount.hidden ? "Token breakdown" : exactNumber.format(total) + " cumulative conversation tokens · View breakdown";
    if (tokenCount.getAttribute("aria-label") !== tokenLabel) {
      tokenCount.setAttribute("aria-label", tokenLabel);
      tokenCount.title = tokenLabel;
    }
    const percent = enabled("context") ? model.tokens?.pct : null;
    const contextTokens = model.tokens;
    const contextDetail = Number.isFinite(contextTokens?.used) && Number.isFinite(contextTokens?.window)
      ? " · " + exactNumber.format(contextTokens.used) + " / " + exactNumber.format(contextTokens.window) + " tokens" : "";
    paintMini(context, percent, contextTone(percent), "Context · " + Math.round(percent) + "% used" + contextDetail);
    const windows = displayedQuotas(currentQuota());
    for (const [minutes, setting, metric] of [[300, "quota5h", fiveHour], [10080, "quotaWeek", weekly]]) {
      const window = enabled(setting) ? windows.find(entry => entry.minutes === minutes) : null;
      paintMini(metric, window?.exact, quotaTone(window?.exact),
        window ? window.label + " · " + window.remaining + "% remaining" : "", window?.resetsAt);
      metric.control.classList.toggle("hud-quota-alert", Boolean(window && settings.quotaAlert > 0 && 100 - window.exact >= settings.quotaAlert));
    }
    weekly.control.classList.toggle("hud-divided", fiveHour.control.hidden);
    setText(branchName, enabled("branch") && model.branch !== "unavailable" ? model.branch ?? "" : "");
    setText(worktreeName, enabled("worktree") ? model.worktree ?? "" : "");
    worktree.hidden = !worktreeName.textContent;
    repoSeparator.hidden = !branchName.textContent;
    repo.classList.toggle("hud-has-branch", Boolean(branchName.textContent));
    repo.title = [model.branch, model.worktreePath].filter(Boolean).join(" · ");
    repo.hidden = !branchName.textContent && worktree.hidden;
  }

  const observe = new MutationObserver(changes => {
    if (nextFrame || !changes.some(change => !root.contains(change.target))) return;
    nextFrame = requestAnimationFrame(() => { nextFrame = null; mount(); });
  });
  let observeTarget;
  function mount() {
    if (isDisposed) return;
    const replacement = document.getElementById(id);
    if (replacement && replacement !== root) {
      root.__hud.dispose();
      return;
    }
    const footers = document.querySelectorAll(footerSelector);
    footer = [...footers].find(candidate => candidate.getClientRects().length &&
      candidate.querySelector(composerSelector)?.getClientRects().length);
    composer = footer?.querySelector(composerSelector);
    if (composer && composer.nextElementSibling !== root) composer.after(root);
    if (!composer && root.isConnected) root.remove();
    const target = footer ?? document.body;
    if (target && target !== observeTarget) {
      observe.disconnect();
      observeTarget = target;
      observe.observe(target, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-label"] });
    }
    renderBar();
  }
  root.__hud = {
    dispose() {
      isDisposed = true;
      document.removeEventListener("visibilitychange", syncClock);
      window.removeEventListener("keydown", keyboard);
      observe.disconnect();
      clearInterval(timerHandle);
      cancelAnimationFrame(nextFrame);
      root.remove();
      if (window.__cbtHudRoot === root) delete window.__cbtHudRoot;
    },
    paint(next) {
      if (model.noteKey !== next.noteKey) {
        body.replaceChildren();
        renderedPanel = "";
        search.value = "";
        kindFilter.value = "";
        statusFilter.value = "";
        seenRunning = Date.now();
      }
      model = next;
      mount();
      renderPanel();
      return { attached: root.isConnected && root.previousElementSibling === composer,
        working: displayedActive, activity: model.activity?.events?.length ?? 0,
        shells: model.activity?.events?.filter(event => event.kind === "Shell").length ?? 0,
        files: model.activity?.events?.filter(event => event.kind === "File").length ?? 0,
        skills: model.activity?.skillUses?.length ?? 0, agents: model.agents?.length ?? 0,
        plugins: model.plugins?.length ?? 0, motion: !motionLabel.matches,
        spinner: root.isConnected ? getComputedStyle(glyph, "::before").animationName !== "none" : false,
        totals: !tokenCount.hidden, context: !context.control.hidden, quotas: !fiveHour.control.hidden || !weekly.control.hidden,
        breakdown: Boolean(model.activity?.usage?.conversation?.input),
        turnBreakdown: Number.isSafeInteger(model.activity?.usage?.turn?.tokens?.total),
        timerActive: Boolean(timerHandle), inspector: selected, inspectorOpen: !panel.hidden,
        design: structure, petEnabled: !pet.hidden };
    },
  };
}
return root.__hud.paint(view ?? {});
