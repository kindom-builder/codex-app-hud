import { readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { rateSample, tokenValues, UsageLedger } from "./hud-usage.mjs";
import { commandText, readableLabel, redactLog, shellTitle } from "./hud-log.mjs";
import { commandCategory, diffStats, safeDetails } from "./center-data.mjs";

const maxEvents = 70;
const maxDetail = 400 * 1024;
const preview = (value, limit = 1500) => typeof value === "string" ? value.slice(0, limit) : "";
const idOf = p => p?.call_id ?? p?.id;
const eventSize = event => (event.command?.length ?? 0) + (event.output?.length ?? 0) + (event.error?.length ?? 0) +
  (event.diff?.length ?? 0) + (event.arguments?.length ?? 0) + (event.result?.length ?? 0);

function milliseconds(duration) {
  if (typeof duration === "number" && duration >= 0) return duration;
  if (typeof duration?.secs === "number") return duration.secs * 1000 + (duration.nanos ?? 0) / 1000000;
  return null;
}

export function pluginConfig(source) {
  const flags = new Map();
  let id;
  for (const line of source.split("\n")) {
    if (/^\s*\[/.test(line)) {
      id = line.match(/^\s*\[plugins\.(?:"([^"]+)"|'([^']+)'|([\w@-]+))\s*\]/)?.slice(1).find(Boolean);
    } else if (id) {
      const enabled = line.match(/^\s*enabled\s*=\s*(true|false)\s*(?:#.*)?$/);
      if (enabled) flags.set(id, enabled[1] === "true");
    }
  }
  return flags;
}

export function identifySkill(path) {
  if (typeof path !== "string") return null;
  const cache = path.match(/\/plugins\/cache\/([^/]+)\/([^/]+)\/[^/]+\/skills\/([^/]+)\/SKILL\.md$/);
  if (cache) return { name: cache[3], pluginId: cache[2] + "@" + cache[1] };
  const local = path.match(/\/skills\/(?:\.system\/)?([^/]+)\/SKILL\.md$/);
  if (local) return { name: local[1], pluginId: null };
  return null;
}

export function readPluginInventory(codexDir) {
  const dirs = path => {
    try { return readdirSync(path, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name); }
    catch { return []; }
  };
  let config;
  try { config = pluginConfig(readFileSync(join(codexDir, "config.toml"), "utf8")); }
  catch { config = new Map(); }
  const cache = join(codexDir, "plugins", "cache");
  const found = new Map();
  for (const market of dirs(cache)) {
    for (const directory of dirs(join(cache, market))) {
      const folder = join(cache, market, directory);
      const versions = dirs(folder).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const version of versions) {
        const install = join(folder, version);
        let manifest;
        for (const file of [join(install, ".codex-plugin", "plugin.json"), join(install, "plugin.json")]) {
          try { manifest = JSON.parse(readFileSync(file, "utf8")); break; } catch { /* alternate layout */ }
        }
        if (!manifest?.name) continue;
        const id = manifest.name + "@" + market;
        const skillFolder = typeof manifest.skills === "string" ? resolve(install, manifest.skills) : "";
        const skills = skillFolder.startsWith(install + sep) ? dirs(skillFolder) : [];
        found.set(id, { id, name: manifest.interface?.displayName ?? manifest.name, version, enabled: config.get(id) ?? null,
          cached: true, skills });
        break;
      }
    }
  }
  for (const [id, enabled] of config) {
    if (!found.has(id)) found.set(id, { id, name: id.split("@")[0], enabled, cached: false, skills: [] });
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export class SessionActivity {
  events = [];
  revision = 0;
  detailSize = 0;
  counted = new Set();
  usage = new UsageLedger();
  currentTools = new Map();
  skillUses = new Map();
  pluginUses = new Map();
  availableSkills = new Set();
  disabledPlugins = [];
  execution = null;
  turnContext = null;
  plan = [];
  turnReport = null;
  compactions = 0;
  working = null;
  lastDurationMs = null;

  add(event) {
    event.turnId ??= this.working?.id;
    if (event.id) {
      const index = this.events.findIndex(row => row.id === event.id && row.kind === event.kind);
      if (index !== -1) this.detailSize -= eventSize(this.events.splice(index, 1)[0]);
    }
    this.events.push(event);
    this.detailSize += eventSize(event);
    while (this.events.length > maxEvents || this.detailSize > maxDetail) this.detailSize -= eventSize(this.events.shift());
    this.revision++;
  }

  first(key) {
    if (this.counted.has(key)) return false;
    if (this.counted.size >= 4096) this.counted.delete(this.counted.values().next().value);
    this.counted.add(key);
    return true;
  }

  endPending() {
    for (const pending of this.currentTools.values()) {
      const previous = this.events.find(event => event.id === pending.id && event.kind === pending.kind);
      if (previous) this.add({ ...previous, status: "Unconfirmed" });
    }
    this.currentTools.clear();
  }

  startTool(event) {
    if (this.currentTools.size >= 128) this.currentTools.delete(this.currentTools.keys().next().value);
    const { id, kind, label, time, pluginId, category } = event;
    this.currentTools.set(id, { id, kind, label, time, pluginId, category });
  }

  plugin(id) {
    if (!this.pluginUses.has(id)) this.pluginUses.set(id, { id, calls: 0, reads: 0, invocations: 0, failures: 0, measuredMs: 0, measuredCalls: 0 });
    return this.pluginUses.get(id);
  }

  skill(path, time, mode, durationMs) {
    const identity = identifySkill(path);
    if (!identity) return;
    const key = (identity.pluginId ?? "") + "/" + identity.name;
    if (!this.skillUses.has(key)) this.skillUses.set(key, { ...identity, reads: 0, invocations: 0, durationMs: null });
    const skill = this.skillUses.get(key);
    if (mode !== "duration") {
      skill[mode]++;
      if (identity.pluginId) this.plugin(identity.pluginId)[mode]++;
      this.usage.addCount(mode === "reads" ? "skillReads" : "skillInvocations");
    }
    skill.lastAt = time;
    if (durationMs !== null && durationMs !== undefined) skill.durationMs = durationMs;
  }

  record(row) {
    const p = row?.payload;
    if (!p) return;
    const time = Date.parse(row.timestamp);
    if (row.type === "compacted") {
      const id = "compaction:" + (p.window_id ?? time);
      if (!this.first(id)) return;
      this.compactions++;
      this.add({ id, kind: "Session", label: "Context compacted", status: "Completed", time });
      return;
    }
    if (row.type === "world_state") {
      if (p.full) this.availableSkills.clear();
      for (const location of ["host_skills", "skills", "cloud_skills"]) {
        const entries = p.state?.[location]?.entries;
        for (const [key, access] of Object.entries(entries ?? {})) {
          try {
            const path = JSON.parse(key).at(-1);
            if (access?.shown && identifySkill(path)) this.availableSkills.add(path);
            else this.availableSkills.delete(path);
          } catch { /* only structured skill references */ }
        }
      }
      return;
    }
    if (row.type === "turn_context") {
      if (Array.isArray(p.disabled_plugin_ids)) this.disabledPlugins = p.disabled_plugin_ids.filter(value => typeof value === "string");
      this.turnContext = {
        model: preview(redactLog(p.model), 80),
        effort: preview(redactLog(p.effort), 40),
        approvals: preview(redactLog(p.approval_policy), 60),
        sandbox: preview(redactLog(typeof p.sandbox_policy === "string" ? p.sandbox_policy : p.sandbox_policy?.type), 60),
      };
      return;
    }
    if (row.type === "response_item") {
      const id = idOf(p);
      if (id && ["function_call", "custom_tool_call"].includes(p.type) && typeof p.name === "string") {
        const name = p.name;
        let argumentsObject;
        try { argumentsObject = typeof p.arguments === "string" ? JSON.parse(p.arguments) : p.arguments; }
        catch { /* structured arguments are optional */ }
        if (name === "update_plan" && Array.isArray(argumentsObject?.plan)) this.setPlan(argumentsObject.plan);
        const cmd = name === "exec_command" && typeof argumentsObject?.cmd === "string" ? redactLog(argumentsObject.cmd) : "";
        const category = cmd ? commandCategory(cmd)
          : /apply_patch/.test(name) ? "Implementing"
          : /spawn_agent|wait_agent|send_input/.test(name) ? "Delegating" : "Using tools";
        const event = { id, kind: "Tool", label: cmd ? shellTitle(cmd, [], identifySkill) : readableLabel(preview(redactLog(name), 150)),
          time, category, command: cmd.slice(0, 32768),
          cwd: cmd ? safeDetails(argumentsObject?.workdir, 2000) : "" };
        this.startTool(event);
        this.add({ ...event, status: "Running" });
      } else if (id && ["function_call_output", "custom_tool_call_output"].includes(p.type)) {
        const pending = this.currentTools.get(id);
        this.currentTools.delete(id);
        const initial = this.events.find(event => event.kind === pending?.kind && event.id === id);
        if (pending) this.add({ ...(initial ?? pending), durationMs: Number.isFinite(time) && Number.isFinite(pending.time)
          ? Math.max(0, time - pending.time) : null, status: "Returned" });
      }
      return;
    }
    if (row.type !== "event_msg") return;
    if (["plan_updated", "update_plan"].includes(p.type) && Array.isArray(p.plan)) {
      this.setPlan(p.plan);
      return;
    }
    if (["error", "stream_error"].includes(p.type)) {
      const reason = safeDetails(p.message ?? p.error?.message, 2000);
      const retry = p.will_retry === true || p.willRetry === true;
      this.add({ id: p.id ?? "error:" + time, kind: "Session", label: retry ? "Retry reported" : "Runtime error",
        status: retry ? "Retrying" : "Failed", time, error: reason });
      this.execution = { state: retry ? "Recovering" : "Failed", label: retry ? "Retry reported" : "Runtime error", since: time };
      return;
    }
    if (p.type === "token_count") {
      this.usage.record(tokenValues(p.info?.total_token_usage), rateSample(p, row.timestamp));
      return;
    }
    if (p.type === "task_started") {
      if (this.working && p.turn_id && this.working.id === p.turn_id) return;
      this.endPending();
      const epoch = p.started_at;
      this.working = { id: p.turn_id, startedAt: Number.isFinite(epoch) ? epoch < 1e12 ? epoch * 1000 : epoch : time };
      this.execution = null;
      this.plan = [];
      this.usage.begin(p.turn_id);
      return;
    }
    if (["task_complete", "turn_aborted", "task_cancelled"].includes(p.type)) {
      if (!this.working || !p.turn_id || this.working.id === p.turn_id) {
        this.lastDurationMs = milliseconds(p.duration_ms);
        const outcome = p.type !== "task_complete" ? "Interrupted"
          : this.execution?.state === "Failed" ? "Failed" : "Completed";
        this.execution = { state: outcome, since: time };
        this.turnReport = { time, duration: this.lastDurationMs, firstTokenMs: milliseconds(p.time_to_first_token_ms),
          summary: safeDetails(p.last_agent_message, 1000), outcome: this.execution.state };
        this.add({ id: "turn:" + (p.turn_id ?? time), kind: "Session", label: "Turn " + this.execution.state.toLowerCase(),
          time, status: this.execution.state, durationMs: this.lastDurationMs });
        this.usage.end(p.turn_id);
        this.working = null;
        this.endPending();
      }
      return;
    }
    if (p.type === "skill_invoked" || p.type === "skill_started" || p.type === "skill_completed") {
      const path = p.path ?? p.skill_path;
      const duration = milliseconds(p.duration_ms ?? p.duration);
      const id = p.invocation_id ?? p.id;
      if (p.type === "skill_completed") this.skill(path, time, "duration", duration);
      else if (!id || this.first("skill:" + id)) this.skill(path, time, "invocations", duration);
      return;
    }
    const item = p.item;
    if (!item || !["item_completed", "item_started"].includes(p.type)) return;
    const running = p.type === "item_started";
    if (running && this.execution?.state === "Recovering") this.execution = null;
    const event = { id: item.id, time, status: running ? "Running" : preview(redactLog(item.status), 50) || "Recorded",
      durationMs: milliseconds(item.duration) };
    if (item.type === "CommandExecution") {
      const parsed = Array.isArray(item.parsed_cmd) ? item.parsed_cmd : [];
      const command = redactLog(commandText(item.command));
      const output = redactLog(item.aggregated_output ?? item.stdout ?? item.output);
      const error = redactLog(item.stderr);
      const execution = { ...event, kind: "Shell", label: preview(redactLog(shellTitle(item.command, parsed, identifySkill)), 140),
        category: commandCategory(command, parsed), cwd: safeDetails(item.cwd, 2000),
        command: preview(command, 32768), output: preview(output, 65536), error: preview(error, 32768),
        truncated: command.length > 32768 || output.length > 65536 || error.length > 32768,
        exitCode: item.exit_code };
      this.add(execution);
      if (running) {
        if (item.id) this.startTool(execution);
        return;
      }
      this.currentTools.delete(item.id);
      for (const [index, action] of parsed.entries()) {
        if (!["read", "list_files", "search"].includes(action.type) || typeof action.path !== "string") continue;
        const path = preview(redactLog(action.path));
        const skill = action.type === "read" && identifySkill(action.path);
        const actionId = item.id ? item.id + ":file:" + index : undefined;
        this.add({ ...event, id: actionId, kind: "File", path,
          label: skill ? "Read " + readableLabel(skill.name) + " skill"
            : ({ read: "Read", list_files: "List", search: "Search" }[action.type]) + " " + (basename(path) || "files") });
        if (skill && item.exit_code === 0 && (!actionId || this.first(actionId))) this.skill(action.path, time, "reads");
      }
    } else if (item.type === "FileChange" && item.changes && !running) {
      for (const [index, [path, change]] of Object.entries(item.changes).slice(0, 30).entries()) {
        const safePath = preview(redactLog(path));
        const rawDiff = change?.unified_diff;
        this.add({ ...event, id: item.id ? item.id + ":change:" + index : undefined, kind: "File", path: safePath,
          operation: readableLabel(change?.type), diff: safeDetails(rawDiff, 45000), diffStats: diffStats(rawDiff),
          label: (readableLabel(change?.type) || "Change") + " " + (basename(safePath) || "file") });
      }
    } else if (item.type === "McpToolCall") {
      const tool = { ...event, kind: "Tool", pluginId: item.pluginId,
        server: safeDetails(item.appName ?? item.server, 150),
        arguments: safeDetails(item.arguments), result: safeDetails(item.result),
        label: readableLabel(preview(redactLog(item.actionName ?? item.tool), 150)) || "MCP tool" };
      this.add(tool);
      if (running && item.id) this.startTool(tool);
      if (!running) {
        this.currentTools.delete(item.id);
        if (typeof item.pluginId === "string" && (!item.id || this.first("plugin-" + item.id))) {
          const plugin = this.plugin(item.pluginId);
          plugin.calls++;
          if (/failed|error/i.test(tool.status)) plugin.failures++;
          if (Number.isFinite(tool.durationMs)) { plugin.measuredMs += tool.durationMs; plugin.measuredCalls++; }
          this.usage.addCount("pluginCalls");
        }
      }
    } else if (["CollabAgentToolCall", "CollabToolCall", "SubAgentActivity"].includes(item.type)) {
      this.add({ ...event, kind: "Agent", label: readableLabel(preview(redactLog(item.tool ?? item.name))) || "Subagent action" });
    }
  }

  setPlan(steps) {
    this.plan = steps.slice(0, 30).filter(step => typeof step?.step === "string").map(step => ({
      step: safeDetails(step.step, 300), status: /^(pending|in_progress|completed)$/.test(step.status) ? step.status : null,
    }));
  }

  recordLines(lines, options) {
    this.usage.historyLimited ||= Boolean(options?.historyLimited);
    for (const line of lines) {
      try { this.record(JSON.parse(line)); } catch { /* partial or unsupported record */ }
    }
  }

  snapshot() {
    return { events: this.events, revision: this.revision, usage: this.usage.snapshot(), execution: this.execution,
      context: this.turnContext, plan: this.plan, turnReport: this.turnReport, compactions: this.compactions,
      working: this.working, lastDurationMs: this.lastDurationMs,
      pending: [...this.currentTools.values()].slice(-16),
      availableSkills: [...this.availableSkills],
      pluginUses: [...this.pluginUses.values()], skillUses: [...this.skillUses.values()],
      disabledPlugins: this.disabledPlugins };
  }
}
