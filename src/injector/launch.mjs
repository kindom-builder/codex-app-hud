import { spawnSync } from "node:child_process";
import { accessSync, closeSync, constants, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  CODEX_APPS, CODEX_REQUIREMENT, VerifiedDebuggerAgent, inspectListener, listDebugTargets, readMainIdentity, runSystem, sameOwner,
} from "./cdp-transport.mjs";

const RUNNING_CODEX = `
ObjC.import("AppKit");
const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier("com.openai.codex");
JSON.stringify(Array.from({ length: apps.count }, (_, i) => Number(apps.objectAtIndex(i).processIdentifier)));
`;

async function runningCodex() {
  const { stdout } = await runSystem("/usr/bin/osascript", ["-l", "JavaScript", "-e", RUNNING_CODEX]);
  const pids = JSON.parse(stdout);
  if (!Array.isArray(pids) || pids.some(pid => !Number.isSafeInteger(pid) || pid <= 0)) throw new Error();
  return pids;
}

async function installedCodex() {
  for (const { bundle, executable } of CODEX_APPS) {
    try { accessSync(executable, constants.X_OK); } catch { continue; }
    try {
      await runSystem("/usr/bin/codesign", ["--verify", "-R=" + CODEX_REQUIREMENT, executable]);
      return bundle;
    } catch { /* try the other supported installation */ }
  }
  throw new Error("No signed Codex executable could be verified in /Applications.");
}

function startCodex(bundle, port) {
  return runSystem("/usr/bin/open", ["-a", bundle, "--args", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=" + port]);
}

async function probe(owner) {
  const agent = new VerifiedDebuggerAgent(owner.port, { owner });
  try { await listDebugTargets(agent); } finally { agent.destroy(); }
}

export function acquireHudLock(dataDir) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const fd = openSync(join(dataDir, ".injector.lock"), constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  // BSD locks follow the opened file description across a fork. Node retains
  // the descriptor for the life of the HUD, including after lockf exits.
  const result = spawnSync("/usr/bin/lockf", ["-s", "-t", "0", "3"], { stdio: ["ignore", "ignore", "ignore", fd] });
  if (result.status === 0) return () => closeSync(fd);
  closeSync(fd);
  if (result.status === 75) return null;
  throw new Error("Could not acquire the local HUD process lock.");
}

export async function prepareHudLaunch(port, {
  running = runningCodex, identity = readMainIdentity, listener = inspectListener,
  installed = installedCodex, launch = startCodex, discover = probe, wait = delay,
  now = Date.now,
} = {}) {
  async function current() {
    let pids;
    try { pids = await running(); }
    catch { throw new Error("Could not check whether Codex is running."); }
    if (!pids.length) return null;
    if (pids.length !== 1) throw new Error("Multiple Codex instances are open. Quit them before starting Codex + HUD.");
    const owner = await identity(pids[0]).catch(() => null);
    if (!owner?.port) throw new Error("Codex is already running without a verified debug port. Quit it normally, then open Codex + HUD.");
    return owner;
  }

  async function verify(owner) {
    try { await discover(owner); }
    catch { throw new Error("The running Codex debug connection could not be verified."); }
    return owner;
  }

  let owner = await current();
  if (owner) return verify(owner);
  const bundle = await installed();
  const available = await listener(port);
  if (available.state !== "No listener") throw new Error("The HUD port is occupied or could not be checked.");
  owner = await current();
  if (owner) return verify(owner);
  try { await launch(bundle, port); }
  catch { throw new Error("macOS could not open Codex."); }

  const deadline = now() + 12000;
  while (now() < deadline) {
    owner = await current();
    if (owner) {
      if (owner.port !== port) throw new Error("Codex opened with a different debugging port.");
      const state = await listener(port, undefined, owner.pid);
      if (state.state === "Loopback only" && state.pid === owner.pid) return verify(owner);
      if (state.state !== "No listener") throw new Error("Unexpected listener on the HUD port.");
    }
    await wait(300);
  }
  throw new Error("Codex did not open a verified debug port. Quit Codex normally before retrying.");
}

export async function watchCodex(owner, stop, { identity = readMainIdentity, wait = delay, signal } = {}) {
  while (!signal?.aborted) {
    const current = await identity(owner.pid).catch(() => null);
    if (signal?.aborted) return;
    if (!sameOwner(owner, current)) {
      stop();
      return;
    }
    try { await wait(1000, undefined, { signal }); } catch { return; }
  }
}

export async function startHudLaunch(
  { port, launchOnly, stop, signal },
  { prepare = prepareHudLaunch, watch = watchCodex } = {},
) {
  const owner = await prepare(port);
  if (!launchOnly) void watch(owner, stop, { signal });
  return owner;
}
