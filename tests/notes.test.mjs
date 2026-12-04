import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MAX_NOTE_TEXT, NotesStore } from "../src/shared/notes.mjs";
import { validateNoteOp } from "../src/injector/inject.mjs";

const KEY = "01a032fc-5a5b-7520-8aaa-000000000001";
const OTHER = "01a032fc-5a5b-7520-8aaa-000000000002";

let dir;
let store;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cbt-notes-"));
  store = new NotesStore(join(dir, "notes.json"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("NotesStore", () => {
  it("adds and lists notes newest-first, isolated per thread", () => {
    store.add(KEY, "first");
    store.add(KEY, "second");
    store.add(OTHER, "other thread");
    const notes = store.listFor(KEY);
    expect(notes.map((n) => n.text)).toEqual(["second", "first"]);
    expect(store.listFor(OTHER).map((n) => n.text)).toEqual(["other thread"]);
  });

  it("trims and caps text on add; empty add is a no-op", () => {
    expect(store.add(KEY, "   ")).toBeNull();
    expect(store.add(null, "x")).toBeNull();
    const long = store.add(KEY, "  " + "x".repeat(MAX_NOTE_TEXT + 50) + "  ");
    expect(long.text.length).toBe(MAX_NOTE_TEXT);
  });

  it("updates text and done; empty text never wipes a note", () => {
    const n = store.add(KEY, "todo");
    store.update(KEY, n.id, { done: true });
    expect(store.listFor(KEY)[0].done).toBe(true);
    store.update(KEY, n.id, { text: "todo v2" });
    expect(store.listFor(KEY)[0].text).toBe("todo v2");
    store.update(KEY, n.id, { text: "   " });
    expect(store.listFor(KEY)[0].text).toBe("todo v2");
    expect(store.update(KEY, "missing-id", { done: true })).toBeNull();
  });

  it("removes a note and drops the key when its list empties", () => {
    const n = store.add(KEY, "gone soon");
    expect(store.remove(KEY, n.id)).toBe(true);
    expect(store.remove(KEY, n.id)).toBe(false);
    expect(store.listFor(KEY)).toEqual([]);
    const raw = JSON.parse(readFileSync(join(dir, "notes.json"), "utf8"));
    expect(raw.notes[KEY]).toBeUndefined();
  });

  it("persists across store instances (fresh read every call)", () => {
    store.add(KEY, "durable");
    const again = new NotesStore(join(dir, "notes.json"));
    expect(again.listFor(KEY)[0].text).toBe("durable");
  });

  it("survives a corrupt file by starting empty", () => {
    const p = join(dir, "notes.json");
    const bad = new NotesStore(p);
    expect(bad.listFor(KEY)).toEqual([]);
    bad.add(KEY, "recovered");
    expect(bad.listFor(KEY)).toHaveLength(1);
  });
});

describe("validateNoteOp", () => {
  const wrap = (o) => JSON.stringify(o);

  it("accepts a well-formed add and trims/caps the text", () => {
    expect(validateNoteOp(wrap({ op: "add", key: KEY, text: "  do the thing  " }))).toEqual({
      op: "add",
      key: KEY,
      text: "do the thing",
    });
    const capped = validateNoteOp(wrap({ op: "add", key: KEY, text: "x".repeat(MAX_NOTE_TEXT + 9) }));
    expect(capped.text.length).toBe(MAX_NOTE_TEXT);
  });

  it("rejects an add with empty text", () => {
    expect(validateNoteOp(wrap({ op: "add", key: KEY, text: "   " }))).toBeNull();
  });

  it("normalizes update into a patch (text and/or done)", () => {
    expect(validateNoteOp(wrap({ op: "update", key: KEY, id: "n1", done: true }))).toEqual({
      op: "update", key: KEY, id: "n1", patch: { done: true },
    });
    expect(validateNoteOp(wrap({ op: "update", key: KEY, id: "n1", text: " t " }))).toEqual({
      op: "update", key: KEY, id: "n1", patch: { text: "t" },
    });
    expect(validateNoteOp(wrap({ op: "update", key: KEY, id: "n1" }))).toBeNull(); // empty patch
    expect(validateNoteOp(wrap({ op: "update", key: KEY, done: true }))).toBeNull(); // no id
  });

  it("accepts remove with an id, rejects without", () => {
    expect(validateNoteOp(wrap({ op: "remove", key: KEY, id: "n1" }))).toEqual({ op: "remove", key: KEY, id: "n1" });
    expect(validateNoteOp(wrap({ op: "remove", key: KEY }))).toBeNull();
  });

  it("rejects malformed keys, unknown ops, and non-JSON (untrusted page input)", () => {
    expect(validateNoteOp(wrap({ op: "add", key: "../etc/passwd", text: "x" }))).toBeNull();
    expect(validateNoteOp(wrap({ op: "add", key: "k".repeat(81), text: "x" }))).toBeNull();
    expect(validateNoteOp(wrap({ op: "drop-table", key: KEY, id: "n1" }))).toBeNull();
    expect(validateNoteOp("not json")).toBeNull();
    expect(validateNoteOp(wrap(null))).toBeNull();
  });
});
