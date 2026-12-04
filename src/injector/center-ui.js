// These panels share the injected renderer's helpers and only receive sanitized view data.
function commandCenterPanels({ element, button, hudIcon, executionPresentation, contextTone, quotaTone, row, hint, codeBlock,
  elapsed, duration, body, pet, model, executionState, quotas, showUsage }) {
  const fmt = new Intl.NumberFormat();
  const number = value => Number.isFinite(value) ? fmt.format(value) : "—";
  const mb = value => Number.isFinite(value) ? (value / 1024 / 1024).toFixed(1) + " MB" : "Unavailable";
  const time = value => Number.isFinite(value) ? new Date(value).toLocaleTimeString() : "";
  const heading = label => element("h3", "hud-heading", label);

  function viewGroup(label, badge) {
    const detail = element("details", "hud-group");
    const head = element("summary", "hud-summary");
    head.append(element("span", "", label));
    if (badge) head.append(element("span", "hud-muted", badge));
    detail.append(head);
    detail.dataset.event = label.slice(0, 150);
    return detail;
  }

  function copy(text, label = "Copy") {
    const control = button(label, "hud-button");
    control.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(text);
        control.textContent = "Copied";
      } catch { control.textContent = "Clipboard unavailable"; }
    });
    return control;
  }

  function link(thread, label) {
    if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(thread ?? "")) return null;
    const go = element("a", "hud-button", label);
    go.href = "codex://threads/" + thread;
    return go;
  }

  function overview() {
    const data = model();
    const activity = data.activity;
    const state = executionState();
    const [tone, symbol] = executionPresentation[state] ?? executionPresentation.Ready;
    const events = activity?.events ?? [];
    const pending = activity?.pending ?? [];
    const turn = activity?.turnReport;
    const turnDuration = duration(turn?.duration);
    const labeled = element("div", "hud-hero");
    labeled.dataset.tone = tone;
    const title = element("div", "hud-hero-text");
    title.append(element("strong", "", state === "Completed" ? "Task completed" : state));
    const operation = data.execution?.label || (state === "Completed" && turn?.outcome === "Completed" ? "Last turn finished successfully" : "");
    if (operation) {
      const description = element("span", "hud-muted", operation);
      description.title = operation;
      title.append(description);
    }
    const stateMark = element("span", "hud-hero-mark");
    stateMark.append(hudIcon(symbol));
    labeled.append(pet, stateMark, title);
    const side = element("div", "hud-hero-side");
    if (state === turn?.outcome && turnDuration) side.append(element("strong", "", turnDuration));
    const modelInfo = activity?.context;
    if (modelInfo?.model) {
      const modelName = modelInfo.model.replace(/^gpt-/i, "GPT-")
        .replace(/-(sol|astra|terra|luna)$/i, (_, variant) => " " + variant[0].toUpperCase() + variant.slice(1));
      const effort = modelInfo.effort?.replace(/^./, letter => letter.toUpperCase());
      const modelLabel = [modelName, effort].filter(Boolean).join(" · ");
      const modelBadge = element("span", "hud-muted hud-model", modelLabel);
      modelBadge.title = modelLabel;
      side.append(modelBadge);
    }
    if (side.childElementCount) labeled.append(side);
    body.append(labeled);
    const cards = element("div", "hud-cards");
    const failures = events.filter(event => event.exitCode || /fail(?:ed)?|error/i.test(event.status)).length;
    const percent = data.tokens?.pct;
    const tiles = [
      ["Context", "layers", Number.isFinite(percent) ? contextTone(percent) : "neutral", Number.isFinite(percent) ? percent + "%" : "—",
        Number.isFinite(data.tokens?.used) ? number(data.tokens.used) + " / " + number(data.tokens.window) : "No context sample", percent],
      ["Tool calls", "plug", "blue", number(events.filter(event => event.kind === "Tool").length), pending.length ? number(pending.length) + " pending" : "Recorded events"],
      ["Commands", "terminal", "orange", number(events.filter(event => event.kind === "Shell").length), "Shell executions"],
      ["Subagents", "agent", "violet", number(data.agents?.length), data.agents ? number(data.agents.filter(agent => agent.working).length) + " active" : ""],
      ["Files", "folder", "teal", number(new Set(events.map(event => event.path).filter(Boolean)).size), "Observed paths"],
      ["Failures", "alert", failures ? "red" : "neutral", number(failures), "Retained history"],
    ];
    for (const [label, symbol, tone, value, note, progress] of tiles) {
      const card = element("div", label === "Context" ? "hud-card hud-context-card" : "hud-card");
      card.dataset.tone = tone;
      const labelNode = element("span", "hud-card-label hud-muted");
      labelNode.append(hudIcon(symbol), element("span", "", label));
      const valueNode = element("span", "hud-card-value");
      valueNode.append(element("strong", "", value));
      if (Number.isFinite(progress)) {
        const meter = element("progress", "hud-meter");
        meter.max = 100;
        meter.value = progress;
        meter.setAttribute("aria-hidden", "true");
        valueNode.append(meter);
      }
      card.append(labelNode, valueNode);
      if (note) card.append(element("span", "hud-muted", note));
      cards.append(card);
    }
    body.append(cards);
    const remaining = quotas();
    if (remaining.length) {
      const card = element("div", "hud-quota-card");
      const heading = button("", "hud-button hud-quota-heading");
      heading.append(hudIcon("usage"), element("span", "", "Usage remaining"), hudIcon("arrow"));
      heading.addEventListener("click", showUsage);
      const grid = element("div", "hud-quota-grid");
      for (const window of remaining) {
        const cell = element("div", "hud-quota-cell");
        cell.dataset.tone = quotaTone(window.remaining);
        const meter = element("progress", "hud-meter");
        meter.max = 100;
        meter.value = window.remaining;
        meter.setAttribute("aria-hidden", "true");
        cell.append(element("span", "hud-muted", window.label), element("strong", "", window.remaining + "%"), meter);
        grid.append(cell);
      }
      card.append(heading, grid);
      body.append(card);
    }
    if (turn) {
      const badge = [turn.outcome, turnDuration].filter(Boolean).join(" · ");
      if (Number.isFinite(turn.firstTokenMs) || turn.summary) {
        const last = viewGroup("Last turn details", badge);
        last.classList.add("hud-last-turn");
        last.dataset.event = "overview:last-turn";
        if (Number.isFinite(turn.firstTokenMs)) last.append(row("Time to first token", duration(turn.firstTokenMs)));
        if (turn.summary) last.append(element("p", "hud-summary-text", turn.summary));
        body.append(last);
      } else body.append(row("Last turn", badge));
    }
    if (activity?.plan?.length) {
      body.append(heading("Recorded plan"));
      for (const step of activity.plan) body.append(row(step.step, ({ in_progress: "In progress", pending: "Pending", completed: "Done" })[step.status] ?? ""));
    }
    for (const chat of data.activeChats ?? []) {
      const entry = link(chat.id, chat.title || "Active chat");
      if (entry && chat.id !== data.noteKey) { entry.title = "Open recorded active chat"; body.append(entry); }
    }
  }

  function files() {
    const data = model();
    body.append(heading("Worktree"), row(data.branch && data.branch !== "unavailable" ? data.branch : "Branch unavailable", data.dirty ? "Changes present" : ""),
      row(data.worktreePath || "Worktree unavailable", data.worktreeKind ?? ""));
    const repository = data.repository;
    if (repository?.files.length) {
      const state = viewGroup("Git working tree", number(repository.files.length) + " entries");
      for (const file of repository.files) state.append(row(file.path, file.change.trim()));
      body.append(state);
    } else if (repository) body.append(hint("Git reports a clean working tree."));
    if (repository?.commits.length) {
      const commits = viewGroup("Recent commits", "");
      for (const commit of repository.commits) commits.append(row(commit.title, commit.hash));
      body.append(commits);
    }
    body.append(heading("Observed file activity"));
    const events = (data.activity?.events ?? []).filter(event => event.kind === "File");
    if (!events.length) body.append(hint("No file events in the retained history."));
    for (const event of events.slice().reverse()) {
      const detail = viewGroup(event.label, event.diffStats ? "+" + event.diffStats.added + " / −" + event.diffStats.removed : time(event.time));
      detail.dataset.event = event.id ?? detail.dataset.event;
      detail.append(row(event.path ?? "", time(event.time)));
      if (event.path) detail.append(copy(event.path, "Copy path"));
      if (event.diff) {
        detail.addEventListener("toggle", () => {
          if (detail.open && !detail.querySelector("pre")) detail.append(codeBlock(event.diff));
        });
      }
      body.append(detail);
    }
  }

  function agents() {
    const data = model();
    body.append(heading("Agent hierarchy"), row("Main agent", data.activity?.context?.model || ""));
    if (!data.agents?.length) body.append(hint("No subagents recorded for this chat."));
    for (const agent of data.agents ?? []) {
      const label = agent.name || agent.role || "Subagent";
      const state = agent.working ? "Open turn" : agent.turnReport?.outcome || agent.status || "Unknown";
      const detail = viewGroup("↳ " + label, state);
      detail.dataset.event = "agent:" + agent.id;
      detail.append(row([agent.role, agent.model, agent.effort].filter(Boolean).join(" · ") || "Configuration unavailable",
        agent.working ? elapsed(Date.now() - agent.working.startedAt) : duration(agent.lastDurationMs)));
      if (Number.isFinite(agent.created)) detail.append(row("Spawn recorded", time(agent.created)));
      if (agent.tokens) detail.append(row("Recorded tokens", number(agent.tokens.total)));
      if (agent.turnReport?.summary) detail.append(element("p", "hud-summary-text", agent.turnReport.summary));
      for (const event of (agent.events ?? []).slice().reverse()) {
        const execution = viewGroup(event.label, duration(event.durationMs));
        if (event.command) execution.append(codeBlock("$ " + event.command, true));
        if (event.output) execution.append(codeBlock(event.output));
        detail.append(execution);
      }
      const nav = link(agent.id, "Open agent chat");
      if (nav) detail.append(nav);
      body.append(detail);
    }
  }

  function health() {
    const data = model();
    const sample = data.metrics;
    body.append(row("Local debug listener", data.debugger || "Unavailable"),
      row("Renderer", data.health === "healthy" ? "Connected" : data.health || "Unavailable"),
      row("Recorded session log", data.sourceAvailable ? "Available" : "Unavailable"),
      row("Sandbox", data.activity?.context?.sandbox || "Unavailable"),
      row("Approval policy", data.activity?.context?.approvals || "Unavailable"));
    if (sample) {
      body.append(heading("Local sample · " + time(sample.at)),
        row("HUD memory", mb(sample.hudRss)),
        row("HUD CPU · since helper start", Number.isFinite(sample.hudCpu) ? sample.hudCpu.toFixed(2) + "%" : "Unavailable"),
        row("ChatGPT CPU · process sample", sample.app ? sample.app.cpu.toFixed(1) + "%" : "Unavailable"),
        row("ChatGPT process RSS · summed", mb(sample.app?.rss)),
        row("ChatGPT main processes", number(sample.app?.processes)), row("HUD helpers", number(sample.hudProcesses)),
        row("Connected windows", number(sample.clients)), row("Watched logs", number(sample.tails)),
        row("Battery", Number.isFinite(sample.battery) ? sample.battery + "%" : "Unavailable"));
    } else body.append(hint("System sample unavailable."));
    body.append(hint("The HUD uses read-only session queries and existing local rendering access. Output appears when Codex records it."));
  }

  function history() {
    const data = model().history;
    body.append(hint("Usage deltas from the last seven local calendar days. A retained tail starts at its first observed baseline."));
    if (!data) { body.append(hint("Usage history unavailable.")); return; }
    body.append(row("Recent logs scanned", number(data.scanned)),
      row("Partial or unavailable logs", number(data.truncated + data.unavailable)));
    const total = data.days.reduce((sum, day) => sum + day.total, 0);
    body.append(row("Observed seven-day total", number(total)));
    const max = Math.max(1, ...data.days.map(day => day.total));
    for (const day of data.days) {
      const meter = element("progress", "hud-history-meter");
      meter.max = max;
      meter.value = day.total;
      meter.setAttribute("aria-label", day.label + " observed tokens");
      const entry = row(day.label, number(day.total));
      entry.insertBefore(meter, entry.lastChild);
      body.append(entry);
    }
    if (data.projects.length) {
      const projects = viewGroup("Project or worktree usage", "");
      for (const project of data.projects) projects.append(row(project.label, number(project.total)));
      body.append(projects);
    }
    if (data.sessions.length) {
      const sessions = viewGroup("Session usage", "");
      for (const session of data.sessions) {
        const entry = row(session.title, number(session.total));
        const nav = link(session.id, "Open");
        if (nav) entry.append(nav);
        sessions.append(entry);
      }
      body.append(sessions);
    }
    body.append(copy(JSON.stringify({ scope: "observed local log deltas", days: data.days,
      scanned: data.scanned, unavailable: data.unavailable, partial: data.truncated }, null, 2), "Copy sanitized statistics"));
  }

  function profiles() {
    body.append(heading("Development profiles"));
    const options = [
      ["Fast", "Make the smallest coherent change. Use a focused check and report the result briefly."],
      ["Balanced", "Inspect the owning code, implement the requested scope, and run relevant checks."],
      ["Deep Work", "Trace the full behavior and edge cases before making changes. Verify normal entry points and recovery cases."],
      ["Debugging", "Reproduce the issue, identify its cause from evidence, and make a narrowly scoped fix."],
      ["Token Saver", "Read only relevant files, batch independent checks, and keep results concise."],
      ["Multi-Agent", "Where explicitly allowed, delegate independent work with clear boundaries. Review and verify each result before integration."],
    ];
    for (const [name, instructions] of options) {
      const entry = row(name, "");
      entry.append(copy(instructions, "Copy instructions"));
      body.append(entry);
    }
  }

  return { overview, files, agents, health, history, profiles, copy };
}
