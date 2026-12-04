import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";

const candidateLimit = 12;
const descendantLimit = 32;
const desktopOriginators = ["codex_work_desktop", "Codex Desktop"];
const canonicalId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;

export const unbound = (mode = "none") => ({ mode, title: null, threadId: null });

function within(root, path) {
  const suffix = relative(root, path);
  return suffix !== "" && suffix !== ".." && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix);
}

function rolloutPath(home, roots, path, allowAlias = true) {
  if (typeof path !== "string" || !path.endsWith(".jsonl")) return null;
  try {
    const resolved = resolve(home, path);
    const rollout = realpathSync(resolved);
    return (allowAlias || resolved === rollout) && roots.some(root => within(root, rollout)) &&
      lstatSync(rollout).isFile() ? rollout : null;
  } catch {
    return null;
  }
}

function selectEligible(db) {
  const columns = new Set(db.prepare("PRAGMA table_info(threads)").all().map(row => row.name));
  if (!["id", "source", "rollout_path"].every(column => columns.has(column)) ||
      (!columns.has("originator") && !columns.has("thread_source"))) {
    throw new Error("Unsupported thread schema");
  }

  const filters = ["source = 'vscode'", "typeof(id) = 'text'", "length(id) BETWEEN 1 AND 128"];
  const params = [];
  if (columns.has("archived")) filters.push("coalesce(archived, 0) = 0");
  if (columns.has("archived_at")) filters.push("coalesce(archived_at, 0) = 0");
  if (columns.has("originator")) {
    filters.push("originator IN (?, ?)");
    params.push(...desktopOriginators);
  }
  if (columns.has("thread_source")) filters.push("thread_source = 'user'");
  else {
    if (columns.has("has_user_event")) filters.push("has_user_event = 1");
    for (const column of ["agent_nickname", "agent_role", "agent_path", "attached_thread_parent_id"]) {
      if (columns.has(column)) filters.push(`coalesce(${column}, '') = ''`);
    }
  }

  const labels = ["name", "title"].filter(column => columns.has(column));
  const label = column => `nullif(trim(${column}), '')`;
  // Current Codex stores the first prompt verbatim in threads.title. Only
  // return it as a display label in schemas/rows where that isn't the case.
  const displayLabels = labels.map(column => columns.has("first_user_message")
    ? `nullif(${label(column)}, trim(first_user_message))` : label(column));
  const display = `coalesce(${[...displayLabels, "'Untitled'"].join(", ")})`;
  const displayExpression = displayLabels.length ? display : "'Untitled'";
  const updated = ["updated_at_ms", "updated_at * 1000", "created_at_ms", "created_at * 1000"]
    .filter(expression => columns.has(expression.split(" ")[0]));
  const order = updated.length ? `coalesce(${[...updated, "0"].join(", ")}) DESC, id DESC` : "id DESC";
  const base = `SELECT id, rollout_path, substr(${displayExpression}, 1, 160) AS label
                FROM threads WHERE ${filters.join(" AND ")}`;

  return {
    recent: () => db.prepare(`${base} ORDER BY ${order} LIMIT 48`).all(...params),
    byId: id => db.prepare(`${base} AND id = ? COLLATE BINARY LIMIT 1`).get(...params, id),
    byTitle: title => {
      if (!labels.length) return [];
      const exactTitle = labels.map(column => `${label(column)} = ? COLLATE BINARY`).join(" OR ");
      return db.prepare(`${base} AND (${exactTitle}) ORDER BY ${order} LIMIT ${candidateLimit}`)
        .all(...params, ...labels.map(() => title));
    },
  };
}

function visibleSession(row) {
  return {
    threadId: row.id,
    title: row.label.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]+/gu, " ").trim() || "Untitled",
  };
}

function readRows(db, { title, threadId }) {
  const eligible = selectEligible(db);
  const hint = title?.trim();
  const matches = threadId === null && hint && !/^(?:openai )?codex$/i.test(hint)
    ? eligible.byTitle(hint) : [];
  const manual = threadId === null ? undefined : eligible.byId(threadId);
  return { matches, manual, recent: eligible.recent() };
}

function selectSession({ matches, manual, recent }, home, root, { title, threadId }) {
  const candidates = [];
  const seen = new Set();
  let mostRecent = null;
  for (const row of [...(manual ? [manual] : matches), ...recent]) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    const path = rolloutPath(home, [root], row.rollout_path);
    if (!path) continue;
    candidates.push(visibleSession(row));
    mostRecent ??= row;
    if (candidates.length >= candidateLimit) break;
  }

  let mode = "none";
  let selected;
  if (threadId !== null) {
    mode = manual ? "manual" : "none";
    selected = manual;
  } else if (title !== null) {
    mode = matches.length === 1 ? "matched" : "ambiguous";
    selected = matches.length === 1 ? matches[0] : undefined;
  } else if (mostRecent) {
    mode = "recent";
    selected = mostRecent;
  }

  const path = selected ? rolloutPath(home, [root], selected.rollout_path) : null;
  const binding = path ? { mode, ...visibleSession(selected) } : unbound(mode === "matched" ? "ambiguous" : "none");
  if (mode === "ambiguous") return { binding: unbound(mode), candidates, path: null };
  return { binding, candidates, path, missing: (threadId !== null || Boolean(selected)) && !path };
}

function readState(path, read) {
  if (!lstatSync(path).isFile()) throw new Error("Invalid thread database");
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    const sidecar = lstatSync(path + suffix, { throwIfNoEntry: false });
    if (sidecar && !sidecar.isFile()) throw new Error("Invalid database sidecar");
  }
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA query_only = ON; PRAGMA temp_store = MEMORY; PRAGMA busy_timeout = 25");
    const query = () => {
      db.exec("BEGIN DEFERRED");
      try { return read(db); }
      finally { db.exec("ROLLBACK"); }
    };
    try {
      return query();
    } catch (error) {
      // A live writer's transient SQLite busy/locked result gets one bounded retry.
      if (![5, 6].includes(error.errcode & 0xff)) throw error;
      return query();
    }
  } finally {
    db.close();
  }
}

export function localSessions(home, request) {
  const codexHome = realpathSync(home);
  const root = join(codexHome, "sessions");
  if (!lstatSync(root).isDirectory()) throw new Error("Invalid sessions directory");
  const rows = readState(join(codexHome, "state_5.sqlite"), db => readRows(db, request));
  return selectSession(rows, codexHome, root, request);
}

export const isCanonicalThreadId = id => typeof id === "string" && canonicalId.test(id);

function readThreadTree(db, id) {
  const threadColumns = new Set(db.prepare("PRAGMA table_info(threads)").all().map(row => row.name));
  const metadata = ["agent_nickname", "agent_role", "model", "reasoning_effort", "tokens_used", "updated_at_ms", "updated_at"]
    .filter(column => threadColumns.has(column));
  const byId = db.prepare(`SELECT ${["id", "rollout_path", ...metadata].join(", ")} FROM threads WHERE id = ? COLLATE BINARY`);
  const parent = byId.get(id);
  if (!parent) return null;
  const columns = db.prepare("PRAGMA table_info(thread_spawn_edges)").all().map(row => row.name);
  if (!columns.includes("parent_thread_id") || !columns.includes("child_thread_id")) {
    return { parent, descendants: null };
  }
  const status = columns.includes("status") ? "status" : "NULL AS status";
  const childrenOf = db.prepare(`SELECT child_thread_id, ${status} FROM thread_spawn_edges
                                WHERE parent_thread_id = ? COLLATE BINARY LIMIT ${descendantLimit + 1}`);
  const seen = new Set([id]);
  const descendants = [];
  const queue = [{ id, depth: 0 }];
  for (const { id: parentId, depth } of queue) {
    const children = childrenOf.all(parentId);
    if (children.length > descendantLimit) return { parent, descendants: null };
    for (const { child_thread_id: childId, status: edgeStatus } of children) {
      if (!isCanonicalThreadId(childId)) return { parent, descendants: null };
      if (seen.has(childId)) continue;
      if (descendants.length >= descendantLimit) return { parent, descendants: null };
      seen.add(childId);
      const child = { ...byId.get(childId), id: childId, depth: depth + 1, parentId, edgeStatus };
      descendants.push(child);
      queue.push(child);
    }
  }
  return { parent, descendants };
}

export function localThreadTree(home, threadId) {
  if (!isCanonicalThreadId(threadId)) return null;
  const codexHome = realpathSync(home);
  const roots = ["sessions", "archived_sessions"].map(dir => join(codexHome, dir))
    .filter(path => lstatSync(path, { throwIfNoEntry: false })?.isDirectory());
  const tree = readState(join(codexHome, "state_5.sqlite"), db => readThreadTree(db, threadId));
  if (!tree) return null;
  const configuredHome = resolve(home);
  const resolveRow = ({ rollout_path: path, ...row }) => ({
    ...row,
    path: rolloutPath(codexHome, roots, typeof path === "string" && isAbsolute(path) && within(configuredHome, path)
      ? relative(configuredHome, path) : path, false),
  });
  return { parent: resolveRow(tree.parent), descendants: tree.descendants?.map(resolveRow) ?? null };
}
