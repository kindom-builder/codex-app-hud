import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { acquireHudLock, prepareHudLaunch, startHudLaunch, watchCodex } from "../src/injector/launch.mjs";
import { NotesStore } from "../src/shared/notes.mjs";
import { SessionStore } from "../src/shared/store.mjs";

const owner = { pid: 42, started: "Wed Dec 2 14:23:00 2026", port: 9223 };
const root = fileURLToPath(new URL("..", import.meta.url));
const signedBundle = "/Applications/ChatGPT.app";

function fixture() {
  const calls = {
    running: vi.fn().mockResolvedValue([owner.pid]),
    identity: vi.fn().mockResolvedValue(owner),
    listener: vi.fn().mockResolvedValue({ state: "No listener" }),
    installed: vi.fn().mockResolvedValue(signedBundle),
    launch: vi.fn().mockResolvedValue(undefined),
    discover: vi.fn().mockResolvedValue(undefined),
    wait: vi.fn().mockResolvedValue(undefined),
  };
  return calls;
}

function temporary(run) {
  const dir = mkdtempSync(join(tmpdir(), "codex-hud-test-"));
  try { return run(dir); }
  finally { rmSync(dir, { force: true, recursive: true }); }
}

describe("Codex + HUD launch lifecycle", () => {
  it("checks the executable and port, opens once and uses the verified owner until it exits", async () => {
    const deps = fixture();
    deps.running.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    deps.listener.mockResolvedValueOnce({ state: "No listener" })
      .mockResolvedValueOnce({ state: "Loopback only", pid: owner.pid });
    deps.identity.mockResolvedValueOnce(owner).mockRejectedValueOnce(new Error("process exited"));
    const stopped = Promise.withResolvers();
    const stop = vi.fn(() => stopped.resolve());
    expect(await startHudLaunch({ port: 9223, stop }, {
      prepare: port => prepareHudLaunch(port, deps),
      watch: (owner, stop, { signal }) => watchCodex(owner, stop, { ...deps, signal }),
    })).toEqual(owner);
    await stopped.promise;
    expect(deps.launch).toHaveBeenCalledExactlyOnceWith(signedBundle, 9223);
    expect(deps.discover).toHaveBeenCalledExactlyOnceWith(owner);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("reuses an already verified debug session and stops on a replaced process", async () => {
    const deps = fixture();
    const otherPort = { ...owner, port: 9224 };
    deps.identity.mockResolvedValueOnce(otherPort);
    expect(await prepareHudLaunch(9223, deps)).toEqual(otherPort);
    expect(deps.discover).toHaveBeenCalledExactlyOnceWith(otherPort);
    expect(deps.launch).not.toHaveBeenCalled();
    const stop = vi.fn();
    deps.identity.mockResolvedValueOnce({ ...otherPort, started: "different" });
    await watchCodex(otherPort, stop, deps);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("prompts the user to quit an ordinary Codex and takes no launch action", async () => {
    const deps = fixture();
    deps.identity.mockResolvedValue({ ...owner, port: null });
    await expect(prepareHudLaunch(9223, deps)).rejects.toThrow("Quit it normally");
    expect(deps.discover).not.toHaveBeenCalled();
    expect(deps.launch).not.toHaveBeenCalled();
    expect(deps.listener).not.toHaveBeenCalled();
  });

  it("stops before launch if prerequisites, port checks, or discovery fail", async () => {
    const missing = fixture();
    missing.running.mockResolvedValue([]);
    missing.installed.mockRejectedValue(new Error("Required executable unavailable"));
    await expect(prepareHudLaunch(9223, missing)).rejects.toThrow("unavailable");
    expect(missing.launch).not.toHaveBeenCalled();
    const occupied = fixture();
    occupied.running.mockResolvedValue([]);
    occupied.listener.mockResolvedValue({ state: "Unexpected listener" });
    await expect(prepareHudLaunch(9223, occupied)).rejects.toThrow("port is occupied");
    expect(occupied.launch).not.toHaveBeenCalled();
    const unverified = fixture();
    unverified.discover.mockRejectedValue(new Error());
    await expect(prepareHudLaunch(9223, unverified)).rejects.toThrow("could not be verified");
    expect(unverified.launch).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform !== "darwin")("prevents duplicate assistants and permits a new launch after release", () => temporary(dir => {
    const data = join(dir, "hud");
    const release = acquireHudLock(data);
    try {
      expect(acquireHudLock(data)).toBeNull();
      const repeat = spawnSync(join(root, "scripts/start-hud.command"), [], {
        cwd: root, encoding: "utf8",
        env: { ...process.env, CODEX_APP_HUD_DATA: join(data, "sessions.json"), CODEX_STATE_DB: join(dir, "state.sqlite") },
      });
      expect(repeat.status).toBe(0);
      expect(repeat.stderr).toContain("a HUD helper is already running");
      expect(statSync(data).mode & 0o777).toBe(0o700);
      expect(statSync(join(data, ".injector.lock")).mode & 0o777).toBe(0o600);
    } finally { release(); }
    const next = acquireHudLock(data);
    expect(next).toBeTypeOf("function");
    next();
  }));

  it.skipIf(process.platform !== "darwin")("rejects invalid arguments at the actual entry and retires the old background paths", () => temporary(dir => {
    const env = { ...process.env, CODEX_APP_HUD_DATA: join(dir, "hud", "sessions.json"), CODEX_STATE_DB: join(dir, "missing.sqlite") };
    const run = (file, args) => spawnSync(file, args, { cwd: root, env, encoding: "utf8" });
    const start = run(join(root, "scripts/start-hud.command"), ["--port", "0"]);
    expect(start.status).toBe(1);
    expect(start.stderr).toContain("Invalid HUD port");
    const legacy = run(join(root, "scripts/launch-codex.sh"), []);
    expect(legacy.status).toBe(2);
    expect(legacy.stderr).toContain("from a Terminal window");
    const auto = run(process.execPath, ["src/injector/inject.mjs", "--auto-relaunch"]);
    expect(auto.status).toBe(0);
    expect(auto.stderr).toContain("--auto-relaunch is retired");
    expect(existsSync(join(dir, "hud"))).toBe(false);
  }));

  it("fails at the actual entry on a missing runtime dependency before invoking the injector", () => temporary(dir => {
    const scripts = join(dir, "scripts");
    mkdirSync(scripts);
    const entry = join(scripts, "start-hud.command");
    copyFileSync(join(root, "scripts/start-hud.command"), entry);
    const result = spawnSync("/bin/bash", [entry], {
      cwd: root, encoding: "utf8", env: { ...process.env, PATH: process.execPath.replace(/\/node$/, "") + ":" + process.env.PATH },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("HUD runtime dependency ws is unavailable");
  }));
});

it("uses private new note and metadata modes and preserves the modes on existing files", () => temporary(dir => {
  const data = join(dir, "hud");
  const metadata = join(data, "sessions.json");
  const notesFile = join(data, "notes.json");
  const sessions = new SessionStore(metadata);
  const notes = new NotesStore(notesFile);
  sessions.ensure({ hostSessionId: "test", title: "Example" });
  notes.add("test", "Example");
  for (const file of [metadata, notesFile]) {
    expect(statSync(file).mode & 0o777).toBe(0o600);
    chmodSync(file, 0o640);
  }
  sessions.ensure({ hostSessionId: "test", title: "Renamed" });
  notes.add("test", "Another");
  expect(statSync(data).mode & 0o777).toBe(0o700);
  for (const file of [metadata, notesFile]) expect(statSync(file).mode & 0o777).toBe(0o640);
}));

it("writes a private diagnostics file containing only the supported health data", () => temporary(dir => {
  const data = join(dir, "hud");
  const entry = new URL("../src/injector/inject.mjs", import.meta.url).href;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e",
    `import { updateHealth } from ${JSON.stringify(entry)}; updateHealth([]);`], {
    cwd: root, encoding: "utf8",
    env: { ...process.env, CODEX_APP_HUD_DATA: join(data, "sessions.json"), CODEX_STATE_DB: join(dir, "state.sqlite") },
  });
  expect(result.status).toBe(0);
  expect(statSync(data).mode & 0o777).toBe(0o700);
  const health = join(data, "injector-health.json");
  expect(statSync(health).mode & 0o777).toBe(0o600);
  chmodSync(health, 0o640);
  const again = spawnSync(process.execPath, ["--input-type=module", "-e",
    `import { updateHealth } from ${JSON.stringify(entry)}; updateHealth([]);`], {
    cwd: root, encoding: "utf8",
    env: { ...process.env, CODEX_APP_HUD_DATA: join(data, "sessions.json"), CODEX_STATE_DB: join(dir, "state.sqlite") },
  });
  expect(again.status).toBe(0);
  expect(statSync(health).mode & 0o777).toBe(0o640);
}));
