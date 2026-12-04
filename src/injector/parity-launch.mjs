import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { dataDir } from "../shared/paths.mjs";
import {
  CODEX_REQUIREMENT, VerifiedDebuggerAgent, inspectListener, listDebugTargets,
  parsePort, readMainIdentity, runSystem, sameOwner,
} from "./cdp-transport.mjs";
import { acquireHudLock } from "./launch.mjs";

const CODEX_EXECUTABLE = "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT";
const INJECTOR = fileURLToPath(new URL("./inject.mjs", import.meta.url));
const PROBE_WINDOW_MS = 8000;
const MAX_LISTENER_PROBES = 20;

function verifyCodexSignature(pid) {
  return runSystem("/usr/bin/codesign", ["--verify", "-R=" + CODEX_REQUIREMENT, String(pid)]);
}

async function discoverVerifiedDebugger(owner, signal) {
  const agent = new VerifiedDebuggerAgent(owner.port, { owner });
  function stop() { agent.destroy(); }
  signal.addEventListener("abort", stop, { once: true });
  try { await listDebugTargets(agent); }
  finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}

function startInjector(owner) {
  return spawn(process.execPath, [
    INJECTOR, "--parity", "--port", String(owner.port),
    "--owner-pid", String(owner.pid), "--owner-started", owner.started,
  ], { stdio: "ignore" });
}

export function createParityLaunchSupervisor({
  identity = readMainIdentity, verifySignature = verifyCodexSignature, listener = inspectListener,
  discover = discoverVerifiedDebugger, start = startInjector, wait = delay, status,
}) {
  let applications = new Map();
  let initialized = false;
  let current = null;
  let stopped = false;

  async function inspect(application, signal) {
    const { pid, source } = application;
    const report = state => { if (!signal.aborted) status({ state, pid, source }); };
    report("checking");
    try {
      const owner = await identity(pid);
      if (signal.aborted) return;
      if (!owner || owner.pid !== pid || owner.executable !== CODEX_EXECUTABLE) throw new Error();
      await verifySignature(pid);
      if (signal.aborted) return;

      // Workspace lifecycle, the absence of log writes, and a quit prompt do
      // not establish that the app has no drafts, pending open events, or work.
      if (!owner.port) return report(source === "existing" ? "ordinary-instance" : "idle-unverified");
      if (parsePort(owner.port) !== owner.port) throw new Error();

      const deadline = performance.now() + PROBE_WINDOW_MS;
      for (let attempt = 0; attempt < MAX_LISTENER_PROBES && !signal.aborted; attempt++) {
        const endpoint = await listener(owner.port, undefined, owner.pid);
        if (signal.aborted) return;
        if (endpoint.state === "Loopback only" && endpoint.pid === owner.pid) {
          await discover(owner, signal);
          if (signal.aborted) return;
          const confirmed = await identity(pid);
          if (signal.aborted) return;
          if (!sameOwner(confirmed, owner)) throw new Error();

          const child = start(owner);
          application.child = child;
          child.once("spawn", () => report("injector-started"));
          const onExit = () => {
            if (application.child !== child) return;
            application.child = null;
            report("injector-stopped");
          };
          child.once("error", onExit);
          child.once("exit", onExit);
          return;
        }
        if (source === "existing" || endpoint.state !== "No listener" || performance.now() >= deadline) break;
        await wait(350, undefined, { signal });
      }
    } catch { /* Locks, signatures and sockets must all be verified. */ }
    report("debugger-unverified");
  }

  function release() {
    current?.controller.abort();
    current?.application.child?.kill("SIGTERM");
    current = null;
  }

  return {
    async update(pids) {
      if (stopped) return;
      applications = new Map(pids.map(pid => [pid, applications.get(pid) ?? { pid, source: initialized ? "launch" : "existing" }]));
      initialized = true;
      if (applications.size !== 1) {
        release();
        status({ state: applications.size ? "multiple-instances" : "waiting" });
        return;
      }

      const application = applications.values().next().value;
      if (current?.application === application) return current.inspection;
      release();
      const controller = new AbortController();
      current = { application, controller, inspection: inspect(application, controller.signal) };
      return current.inspection;
    },
    stop(state = "stopped") {
      if (stopped) return;
      stopped = true;
      release();
      status({ state });
    },
  };
}

function writeStatus(directory, value) {
  const tmp = join(directory, `status.${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify(value) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(tmp, join(directory, "status.json"));
  } finally {
    rmSync(tmp, { force: true });
  }
}

function startWatcher(watcherPath) {
  if (process.platform !== "darwin" || !watcherPath || !isAbsolute(watcherPath)) throw new Error();
  const directory = join(dataDir, "parity-launch");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const metadata = lstatSync(directory);
  if (!metadata.isDirectory() || metadata.uid !== process.getuid() || (metadata.mode & 0o077) !== 0) throw new Error();
  const release = acquireHudLock(directory);
  if (!release) return;
  process.once("exit", release);

  const watcher = spawn(watcherPath, [], { stdio: ["ignore", "pipe", "ignore"] });
  const lines = createInterface({ input: watcher.stdout, crlfDelay: Infinity });
  let stopped = false;
  const supervisor = createParityLaunchSupervisor({ status: value => {
    try { writeStatus(directory, value); }
    catch { console.error("[parity-launch] Could not write the local status."); }
  } });

  function stop(failed) {
    if (stopped) return;
    stopped = true;
    supervisor.stop(failed ? "watcher-unavailable" : "stopped");
    lines.close();
    watcher.kill("SIGTERM");
    if (failed) process.exitCode = 1;
  }

  lines.on("line", line => {
    try {
      const pids = JSON.parse(line);
      if (!Array.isArray(pids) || pids.length > 16 || pids.some(pid => !Number.isSafeInteger(pid) || pid <= 0)) throw new Error();
      void supervisor.update(pids).catch(() => stop(true));
    } catch { stop(true); }
  });
  lines.once("close", () => stop(true));
  lines.once("error", () => stop(true));
  watcher.once("error", () => stop(true));
  process.once("SIGINT", () => stop(false));
  process.once("SIGTERM", () => stop(false));
  process.stdout.on("error", () => stop(true));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try { startWatcher(process.argv[2]); }
  catch {
    console.error("[parity-launch] Could not start the local workspace watcher.");
    process.exitCode = 1;
  }
}
