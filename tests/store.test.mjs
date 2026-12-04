import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { SessionStore, deriveHostKey, extractHostSessionId } from "../src/shared/store.mjs";

const cleanups = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()();
});

function tempStorePath() {
  const dir = mkdtempSync(join(tmpdir(), "cbt-store-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "sessions.json");
}

describe("host session id extraction", () => {
  it("reads Codex's thread_id (observed shape from the step-zero spike)", () => {
    const meta = { progressToken: 3, thread_id: "01a0461c-2617-71c0", threadId: "01a0461c-2617-71c0" };
    expect(extractHostSessionId(meta)).toBe("01a0461c-2617-71c0");
  });

  it("falls back to ChatGPT's openai/session", () => {
    expect(extractHostSessionId({ "openai/session": "conv-A" })).toBe("conv-A");
  });

  it("prefers thread_id over openai/session when both are present", () => {
    expect(extractHostSessionId({ "openai/session": "conv-A", thread_id: "t-1" })).toBe("t-1");
  });

  it("returns null for missing, empty, or non-string values", () => {
    expect(extractHostSessionId(undefined)).toBeNull();
    expect(extractHostSessionId({})).toBeNull();
    expect(extractHostSessionId({ thread_id: "" })).toBeNull();
    expect(extractHostSessionId({ thread_id: 42, progressToken: 1 })).toBeNull();
  });
});

describe("identity resolution order", () => {
  it("prefers the host session id over an explicit key", () => {
    const store = new SessionStore();
    const a = store.ensure({ hostSessionId: "host-A", title: "A" });
    expect(a.keySource).toBe("host-session");
    expect(a.record.conversationKey).toBe(deriveHostKey("host-A"));

    // Same host id + a bogus explicit key still resolves to the host record.
    const again = store.ensure({ hostSessionId: "host-A", explicitKey: "session_bogus", title: "A2" });
    expect(again.record).toBe(a.record);
    expect(again.record.title).toBe("A2");
  });

  it("falls back to the explicit key when host meta is absent", () => {
    const store = new SessionStore();
    const made = store.ensure({ explicitKey: "session_manual", title: "manual" });
    expect(made.keySource).toBe("explicit");
    const found = store.resolve({ explicitKey: "session_manual" });
    expect(found.record).toBe(made.record);
    expect(found.keySource).toBe("explicit");
  });

  it("mints a key when neither source is available", () => {
    const store = new SessionStore();
    const { record, keySource } = store.ensure({ title: "orphan" });
    expect(keySource).toBe("minted");
    expect(record.conversationKey).toMatch(/^session_[0-9a-f-]{36}$/);
  });
});

describe("alias merging", () => {
  it("adopts a minted-era record under a later host session id, keeping the old key as alias", () => {
    const store = new SessionStore();
    const minted = store.ensure({ title: "early" });
    const mintedKey = minted.record.conversationKey;

    const adopted = store.resolve({ hostSessionId: "host-B", explicitKey: mintedKey });
    expect(adopted.keySource).toBe("host-session");
    expect(adopted.record.conversationKey).toBe(deriveHostKey("host-B"));
    expect(adopted.record.aliases).toContain(mintedKey);
    expect(adopted.record.title).toBe("early");

    // Both keys resolve to the same record afterwards.
    expect(store.lookup(mintedKey)).toBe(adopted.record);
    expect(store.lookup(deriveHostKey("host-B"))).toBe(adopted.record);
  });
});

describe("session isolation", () => {
  it("keeps two conversations independent even when they share a worktree", () => {
    const store = new SessionStore();
    const one = store.ensure({ hostSessionId: "host-1", title: "one", worktreePath: "/tmp/shared" });
    const two = store.ensure({ hostSessionId: "host-2", title: "two", worktreePath: "/tmp/shared" });
    expect(one.record.conversationKey).not.toBe(two.record.conversationKey);
    expect(one.record.title).toBe("one");
    expect(two.record.title).toBe("two");
    expect(one.record.currentWorktree.path).toBe(two.record.currentWorktree.path);
  });

  it("a second call in the same conversation does not fork the record", () => {
    const store = new SessionStore();
    const first = store.ensure({ hostSessionId: "host-C", title: "t", worktreePath: "/tmp/x" });
    const second = store.ensure({ hostSessionId: "host-C", title: "t" });
    expect(second.record).toBe(first.record);
    expect(second.record.currentWorktree.path).toBe("/tmp/x");
    expect([...store.records.keys()]).toHaveLength(1);
  });
});

describe("persistence and versioning", () => {
  it("restores records, host index, and aliases from disk", () => {
    const file = tempStorePath();
    const store = new SessionStore(file);
    const minted = store.ensure({ title: "persisted" });
    store.resolve({ hostSessionId: "host-D", explicitKey: minted.record.conversationKey });

    const reloaded = new SessionStore(file);
    const byHost = reloaded.resolve({ hostSessionId: "host-D" });
    expect(byHost.record.title).toBe("persisted");
    expect(reloaded.lookup(minted.record.conversationKey)).toBe(byHost.record);
    expect(JSON.parse(readFileSync(file, "utf8")).schemaVersion).toBe(1);
  });

  it("bumps version only when the snapshot fingerprint changes", () => {
    const store = new SessionStore();
    const { record } = store.ensure({ hostSessionId: "host-E", title: "v" });
    const v1 = store.bumpIfChanged(record, "fp-1");
    expect(store.bumpIfChanged(record, "fp-1")).toBe(v1);
    expect(store.bumpIfChanged(record, "fp-2")).toBe(v1 + 1);
  });
});
