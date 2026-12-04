import { once } from "node:events";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { emptyMetrics, RolloutStatistics } from "./rollout-stats.mjs";
import { localSessions, unbound } from "./session-state.mjs";

const cacheLimit = 4;
const lineLimit = 8 * 1024;

function validField(value, limit) {
  return value === null || (typeof value === "string" && value.length <= limit);
}

function unavailable(requestId, binding = unbound(), candidates = []) {
  return { requestId, binding, candidates, metrics: emptyMetrics(), status: "unavailable" };
}

export function createStatsWorker(home = process.env.CODEX_HOME || join(homedir(), ".codex")) {
  const files = new Map();
  return request => {
    if (!Number.isSafeInteger(request?.requestId)) return null;
    const { requestId, title, threadId } = request;
    if (!validField(title, 512) || !validField(threadId, 128)) return unavailable(requestId);

    let selected;
    try { selected = localSessions(home, request); }
    catch { return unavailable(requestId); }
    const { binding, candidates, path, missing } = selected;
    if (!path) {
      if (missing) files.delete(threadId);
      return { requestId, binding, candidates, metrics: emptyMetrics(), status: missing ? "unavailable" : "empty" };
    }

    const key = binding.threadId;
    const cached = files.get(key);
    const rollout = cached?.path === path ? cached : new RolloutStatistics(path);
    try {
      const metrics = rollout.read();
      files.delete(key);
      files.set(key, rollout);
      if (files.size > cacheLimit) files.delete(files.keys().next().value);
      const observed = Object.values(metrics).some(value => typeof value === "number");
      return { requestId, binding, candidates, metrics, status: observed ? "ok" : "empty" };
    } catch {
      files.delete(key);
      return unavailable(requestId, binding, candidates);
    }
  };
}

// Keep stdin framed and bounded even if the caller sends a malformed line.
async function* requests(input) {
  let pieces = [];
  let size = 0;
  for await (const chunk of input) {
    let from = 0;
    while (from < chunk.length) {
      const newline = chunk.indexOf(10, from);
      const end = newline === -1 ? chunk.length : newline;
      if (size <= lineLimit) {
        size += end - from;
        if (size <= lineLimit) pieces.push(chunk.subarray(from, end));
        else pieces = [];
      }
      if (newline !== -1) {
        if (size > 0 && size <= lineLimit) {
          let request;
          try { request = JSON.parse(Buffer.concat(pieces, size).toString("utf8")); }
          catch { /* skip malformed frames */ }
          if (request) yield request;
        }
        pieces = [];
        size = 0;
      }
      from = end + 1;
    }
  }
}

async function main() {
  const snapshot = createStatsWorker();
  for await (const request of requests(process.stdin)) {
    const response = snapshot(request);
    if (response && !process.stdout.write(JSON.stringify(response) + "\n")) await once(process.stdout, "drain");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(() => { process.exitCode = 1; });
}
