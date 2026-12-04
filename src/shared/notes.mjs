// Per-conversation sticky notes (todos). Keyed by the STABLE server thread id
// so notes survive app restarts; a session-local client-new-thread id must be
// resolved to its server id before notes attach (the injector does this).
//
// Storage is a single JSON file next to sessions.json:
//   { version: 1, notes: { "<threadId>": [ {id, text, done, createdAt, updatedAt} ] } }
//
// Reads are always fresh from disk (no cache): the daemon and any future CLI
// share the file, and note volume is tiny.

import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const MAX_NOTE_TEXT = 500;

export class NotesStore {
  constructor(filePath) {
    this.filePath = filePath;
  }

  #read() {
    try {
      const data = JSON.parse(readFileSync(this.filePath, "utf8"));
      if (data && typeof data === "object" && data.notes && typeof data.notes === "object") {
        return { ...data, notes: Object.assign(Object.create(null), data.notes) };
      }
    } catch { /* missing or corrupt → start empty */ }
    return { version: 1, notes: Object.create(null) };
  }

  #write(data) {
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
    writeFileSync(this.filePath, JSON.stringify(data, null, 2), { mode: 0o600 });
  }

  // Newest first (notes are appended chronologically, so reverse is
  // deterministic — no timestamp tie-break issues).
  listFor(key) {
    if (!key) return [];
    return [...(this.#read().notes[key] ?? [])].reverse();
  }

  add(key, text) {
    const t = String(text ?? "").trim().slice(0, MAX_NOTE_TEXT);
    if (!key || !t) return null;
    const data = this.#read();
    const now = new Date().toISOString();
    const note = { id: randomUUID(), text: t, done: false, createdAt: now, updatedAt: now };
    (data.notes[key] ??= []).push(note);
    this.#write(data);
    return note;
  }

  update(key, id, patch = {}) {
    const data = this.#read();
    const note = (data.notes[key] ?? []).find((n) => n.id === id);
    if (!note) return null;
    if (typeof patch.text === "string") {
      const t = patch.text.trim().slice(0, MAX_NOTE_TEXT);
      if (t) note.text = t; // an empty edit never wipes a note; delete is explicit
    }
    if (typeof patch.done === "boolean") note.done = patch.done;
    note.updatedAt = new Date().toISOString();
    this.#write(data);
    return note;
  }

  remove(key, id) {
    const data = this.#read();
    const arr = data.notes[key] ?? [];
    const i = arr.findIndex((n) => n.id === id);
    if (i < 0) return false;
    arr.splice(i, 1);
    if (!arr.length) delete data.notes[key]; // keep the file tidy
    this.#write(data);
    return true;
  }
}
