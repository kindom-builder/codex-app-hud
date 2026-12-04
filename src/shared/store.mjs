import { createHash, randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const SCHEMA_VERSION = 1;

/** Canonical key derived from the host-provided anonymized conversation id. */
export function deriveHostKey(hostSessionId) {
  const digest = createHash("sha256").update(String(hostSessionId)).digest("hex");
  return `session_${digest.slice(0, 16)}`;
}

export function mintKey() {
  return `session_${randomUUID()}`;
}

/**
 * Host meta keys that carry a conversation/thread id, in preference order.
 * Codex Desktop sends `thread_id`/`threadId` (verified 2026-08-28, app 26.820 /
 * codex 0.150.0-alpha.8); ChatGPT documents `openai/session`.
 */
export const HOST_SESSION_META_KEYS = [
  "thread_id",
  "threadId",
  "openai/session",
  "openai/conversationId",
  "mcp/session",
];

/** Extract the host-provided conversation id from a tool call's _meta, or null. */
export function extractHostSessionId(meta) {
  if (!meta || typeof meta !== "object") return null;
  for (const key of HOST_SESSION_META_KEYS) {
    const value = meta[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return null;
}

/**
 * Session records keyed by conversationKey, with secondary indexes so a
 * record stays reachable through the host session id and through every
 * previously issued key (aliases). Identity resolution order:
 * host session id > explicit key > minted key.
 */
export class SessionStore {
  /** @param {string|null} filePath JSON persistence path; null keeps the store in memory (tests). */
  constructor(filePath = null) {
    this.filePath = filePath;
    /** @type {Map<string, object>} conversationKey -> record */
    this.records = new Map();
    /** @type {Map<string, string>} hostSessionId -> conversationKey */
    this.byHost = new Map();
    /** @type {Map<string, string>} alias key -> conversationKey */
    this.byAlias = new Map();
    if (filePath) this.#load();
  }

  /** Look a record up by primary key or alias. */
  lookup(key) {
    if (!key) return null;
    return this.records.get(key) ?? this.records.get(this.byAlias.get(key)) ?? null;
  }

  /**
   * Resolve identity without creating anything (read path).
   * @returns {{record: object|null, keySource: "host-session"|"explicit"|null}}
   */
  resolve({ hostSessionId = null, explicitKey = null } = {}) {
    if (hostSessionId) {
      const primary = this.byHost.get(hostSessionId);
      if (primary) return { record: this.records.get(primary), keySource: "host-session" };
      // Host id is new, but the model may have echoed a key from an earlier
      // (pre-host-meta) record: adopt it under the host id.
      const adopted = this.lookup(explicitKey);
      if (adopted) return { record: this.#adopt(adopted, hostSessionId), keySource: "host-session" };
      return { record: null, keySource: "host-session" };
    }
    const record = this.lookup(explicitKey);
    return { record, keySource: record ? "explicit" : null };
  }

  /**
   * Resolve-or-create (init path).
   * @returns {{record: object, keySource: "host-session"|"explicit"|"minted"}}
   */
  ensure({ hostSessionId = null, explicitKey = null, title = null, worktreePath = null } = {}) {
    const { record: existing, keySource } = this.resolve({ hostSessionId, explicitKey });
    if (existing) {
      this.#update(existing, { title, worktreePath });
      return { record: existing, keySource: keySource ?? "explicit" };
    }
    let key;
    let source;
    if (hostSessionId) {
      key = deriveHostKey(hostSessionId);
      source = "host-session";
    } else if (explicitKey) {
      key = explicitKey;
      source = "explicit";
    } else {
      key = mintKey();
      source = "minted";
    }
    const now = new Date().toISOString();
    const record = {
      conversationKey: key,
      hostSessionId: hostSessionId ?? null,
      aliases: [],
      title: title ?? "Untitled session",
      currentWorktree: worktreePath ? { path: worktreePath, label: worktreeLabel(worktreePath) } : null,
      modules: [
        { type: "session", enabled: true },
        { type: "worktree", enabled: true },
        { type: "branch", enabled: true },
      ],
      uiState: { expanded: true },
      schemaVersion: SCHEMA_VERSION,
      version: 1,
      lastSnapshotFingerprint: null,
      createdAt: now,
      updatedAt: now,
    };
    this.records.set(key, record);
    if (hostSessionId) this.byHost.set(hostSessionId, key);
    this.#persist();
    return { record, keySource: source };
  }

  /**
   * Bump the record version when the rendered snapshot changed.
   * @returns {number} current version
   */
  bumpIfChanged(record, fingerprint) {
    if (record.lastSnapshotFingerprint !== fingerprint) {
      record.lastSnapshotFingerprint = fingerprint;
      record.version += 1;
      record.updatedAt = new Date().toISOString();
      this.#persist();
    }
    return record.version;
  }

  /** Merge a keyless-era record under a newly seen host session id. The host-derived key wins as canonical. */
  #adopt(record, hostSessionId) {
    const hostKey = deriveHostKey(hostSessionId);
    const oldKey = record.conversationKey;
    if (oldKey !== hostKey) {
      this.records.delete(oldKey);
      record.aliases = [...new Set([...record.aliases, oldKey])];
      record.conversationKey = hostKey;
      this.records.set(hostKey, record);
      for (const alias of record.aliases) this.byAlias.set(alias, hostKey);
    }
    record.hostSessionId = hostSessionId;
    this.byHost.set(hostSessionId, record.conversationKey);
    record.updatedAt = new Date().toISOString();
    this.#persist();
    return record;
  }

  #update(record, { title, worktreePath }) {
    let changed = false;
    if (title && title !== record.title) {
      record.title = title;
      changed = true;
    }
    if (worktreePath && worktreePath !== record.currentWorktree?.path) {
      record.currentWorktree = { path: worktreePath, label: worktreeLabel(worktreePath) };
      changed = true;
    }
    if (changed) {
      record.updatedAt = new Date().toISOString();
      this.#persist();
    }
  }

  #load() {
    let raw;
    try {
      raw = readFileSync(this.filePath, "utf8");
    } catch {
      return; // first run
    }
    try {
      const data = JSON.parse(raw);
      for (const record of data.records ?? []) {
        this.records.set(record.conversationKey, record);
        if (record.hostSessionId) this.byHost.set(record.hostSessionId, record.conversationKey);
        for (const alias of record.aliases ?? []) this.byAlias.set(alias, record.conversationKey);
      }
    } catch {
      console.error("[store] ignoring invalid session metadata");
    }
  }

  #persist() {
    if (!this.filePath) return;
    const payload = JSON.stringify({ schemaVersion: SCHEMA_VERSION, records: [...this.records.values()] }, null, 2);
    const tmp = `${this.filePath}.${randomUUID()}.tmp`;
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const existing = statSync(this.filePath, { throwIfNoEntry: false });
    try {
      writeFileSync(tmp, payload, { flag: "wx", mode: 0o600 });
      if (existing) chmodSync(tmp, existing.mode & 0o777);
      renameSync(tmp, this.filePath);
    } finally {
      try { unlinkSync(tmp); } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
  }
}

export function worktreeLabel(worktreePath) {
  return worktreePath.replace(/\/+$/, "").split("/").pop() || worktreePath;
}
