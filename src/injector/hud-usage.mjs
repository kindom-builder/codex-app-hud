const fields = {
  input: "input_tokens",
  cached: "cached_input_tokens",
  output: "output_tokens",
  reasoning: "reasoning_output_tokens",
  total: "total_tokens",
};

export function tokenValues(record) {
  if (!record) return null;
  const values = {};
  for (const [key, field] of Object.entries(fields)) {
    const value = record[field];
    if (Number.isSafeInteger(value) && value >= 0) values[key] = value;
  }
  return Object.keys(values).length ? values : null;
}

function difference(current, baseline) {
  const result = {};
  for (const [key, value] of Object.entries(current)) {
    const before = baseline[key];
    if (Number.isSafeInteger(before) && value >= before) result[key] = value - before;
  }
  return Object.keys(result).length ? result : null;
}

export function rateSample(payload, timestamp) {
  const limits = ["primary", "secondary"].flatMap(slot => {
    const value = payload.rate_limits?.[slot];
    if (!Number.isFinite(value?.used_percent) || !Number.isFinite(value?.window_minutes)) return [];
    return [{ pct: value.used_percent, winMin: value.window_minutes,
      resetsAt: Number.isFinite(value.resets_at) ? value.resets_at : null }];
  });
  return limits.length ? { ts: typeof timestamp === "string" ? timestamp : null,
    limitId: payload.rate_limits.limit_id ?? null, limits } : null;
}

export class UsageLedger {
  conversation = null;
  quota = null;
  turn = null;
  historyLimited = false;

  begin(id) {
    this.turn = { id, closed: false, baseline: this.conversation, baselineQuota: this.quota,
      usage: null, quota: null, pluginCalls: 0, skillInvocations: 0, skillReads: 0 };
  }

  end(id) {
    if (this.turn && (!id || this.turn.id === id)) this.turn.closed = true;
  }

  addCount(key) {
    if (this.turn && !this.turn.closed) this.turn[key]++;
  }

  record(snapshot, rate) {
    if (snapshot) this.conversation = snapshot;
    if (rate) this.quota = rate;
    const turn = this.turn;
    if (!turn || turn.closed) return;
    if (snapshot) {
      const baseline = turn.baseline ?? (!this.historyLimited ? Object.fromEntries(Object.keys(snapshot).map(key => [key, 0])) : null);
      if (baseline && Number.isSafeInteger(baseline.total) && Number.isSafeInteger(snapshot.total) && snapshot.total < baseline.total) {
        turn.counterReset = true;
      }
      if (baseline) turn.usage = turn.counterReset ? null : difference(snapshot, baseline);
    }
    if (rate && turn.baselineQuota && turn.baselineQuota.limitId === rate.limitId) {
      turn.quota = rate.limits.flatMap(current => {
        const previous = turn.baselineQuota.limits.find(limit => limit.winMin === current.winMin);
        return previous && current.resetsAt !== null && previous.resetsAt === current.resetsAt && current.pct >= previous.pct
          ? [{ minutes: current.winMin, resetsAt: current.resetsAt, points: Number((current.pct - previous.pct).toFixed(3)) }] : [];
      });
    }
  }

  snapshot() {
    const turn = this.turn;
    return { conversation: this.conversation, quota: this.quota, turn: turn ? {
      closed: turn.closed, tokens: turn.usage, quota: turn.quota, pluginCalls: turn.pluginCalls,
      skillInvocations: turn.skillInvocations, skillReads: turn.skillReads,
    } : null };
  }
}
