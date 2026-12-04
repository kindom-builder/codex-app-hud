import { describe, expect, it } from "vitest";
import { allowedTarget, commandCategory, diffStats, displayState, safeDetails, usagePoints } from "../src/injector/center-data.mjs";
import { listenerState } from "../src/injector/cdp-transport.mjs";
import { SessionActivity } from "../src/injector/session-activity.mjs";
import { UsageLedger, tokenValues } from "../src/injector/hud-usage.mjs";

const time = "2026-11-30T05:40:00Z";
const record = payload => ({ type: "event_msg", timestamp: time, payload });
const token = (input, output) => ({ total_tokens: input + output, input_tokens: input, output_tokens: output });
const line = (input, output) => JSON.stringify(record({ type: "token_count", info: { total_token_usage: token(input, output) } }));

describe("the desktop boundary", () => {
  const base = { id: "abc", type: "page", url: "app://-/index.html", webSocketDebuggerUrl: "ws://127.0.0.1:9223/devtools/page/abc" };
  it("attaches only to the permitted local application renderer and socket", () => {
    expect(allowedTarget(base, 9223)).toBe(true);
    for (const target of [
      { url: "https://chatgpt.com/api/auth/session" }, { url: "https://github.com/example/work" },
      { url: "app://-/unverified.html" }, { type: "iframe" }, { webSocketDebuggerUrl: "ws://192.168.0.4:9223/devtools/page/abc" },
      { webSocketDebuggerUrl: "ws://127.0.0.1:9223/devtools/page/other" },
      { webSocketDebuggerUrl: "ws://user:secret@127.0.0.1:9223/devtools/page/abc" },
    ]) expect(allowedTarget({ ...base, ...target }, 9223)).toBe(false);
  });

  it("rejects any non-loopback listener, even with a loopback listener present", () => {
    expect(listenerState("p1\nn127.0.0.1:9223\nn[::1]:9223\n", 9223)).toBe("Loopback only");
    expect(listenerState("p1\nn127.0.0.1:9223\np2\nn[::1]:9223\n", 9223)).toBe("Unexpected listener");
    expect(listenerState("p1\nn127.0.0.1:9223\np2\nn*:9223\n", 9223)).toBe("Unexpected listener");
    expect(listenerState("", 9223)).toBe("Unavailable");
  });

  it("removes nested credentials and text tokens from tool detail", () => {
    const output = safeDetails({ nested: { Authorization: "sensitive-key", handler: "lookup" }, result: "url https://alice:sensitive-pass@host/path" });
    expect(output).toContain("lookup");
    expect(output).not.toContain("sensitive-key");
    expect(output).not.toContain("sensitive-pass");
  });
});

describe("recorded execution", () => {
  it("uses an observable command category and preserves recorded code change counts", () => {
    expect(commandCategory("pnpm test")).toBe("Testing");
    expect(commandCategory("cat x", [{ type: "read" }])).toBe("Exploring");
    expect(diffStats("--- a\n+++ b\n@@ -1 +1,2 @@\n-old\n+new\n+second")).toEqual({ added: 2, removed: 1 });
    expect(diffStats("no hunks")).toBeNull();
  });

  it("tracks retry, tool state, compaction, and the actual turn result without exposing reasoning", () => {
    const s = new SessionActivity();
    s.record(record({ type: "task_started", turn_id: "turn" }));
    s.record(record({ type: "error", will_retry: true, message: "connection reset" }));
    expect(displayState(s.snapshot()).state).toBe("Recovering");
    s.record(record({ type: "item_started", item: { type: "CommandExecution", id: "cmd", command: ["pnpm", "test"] } }));
    expect(displayState(s.snapshot()).state).toBe("Testing");
    s.record({ type: "compacted", timestamp: time, payload: { window_id: "window", message: "private reasoning" } });
    s.record({ type: "compacted", timestamp: time, payload: { window_id: "window" } });
    s.record(record({ type: "task_complete", turn_id: "turn", duration_ms: 900, time_to_first_token_ms: 100 }));
    const view = s.snapshot();
    expect(displayState(view).state).toBe("Completed");
    expect(view.compactions).toBe(1);
    expect(view.turnReport.firstTokenMs).toBe(100);
    expect(JSON.stringify(view)).not.toContain("private reasoning");
  });
});

describe("usage accounting", () => {
  it("counts only positive observed deltas and excludes a truncated starting baseline", () => {
    const rows = [line(100, 30), line(100, 30), line(180, 40), line(200, 50)];
    expect(usagePoints(rows, false, 0).map(item => item.counts.total)).toEqual([90, 30]);
    expect(usagePoints(rows, true, 0).map(item => item.counts.total)).toEqual([130, 90, 30]);
  });

  it("withholds current turn totals after an underlying counter resets", () => {
    const l = new UsageLedger();
    l.record(tokenValues(token(100, 20)));
    l.begin("turn");
    l.record(tokenValues(token(10, 3)));
    l.record(tokenValues(token(120, 30)));
    expect(l.snapshot().turn.tokens).toBeNull();
    expect(l.snapshot().conversation.total).toBe(150);
  });
});
