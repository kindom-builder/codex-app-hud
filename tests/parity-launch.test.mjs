import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { createParityLaunchSupervisor } from "../src/injector/parity-launch.mjs";

const executable = "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT";
const signedOwner = { pid: 101, started: "Wed Dec 2 09:00:00 2026", executable, port: 9223 };

function harness(overrides = {}) {
  const child = new EventEmitter();
  child.kill = vi.fn();
  const status = vi.fn();
  const identity = vi.fn(async pid => pid === signedOwner.pid ? signedOwner : null);
  const verifySignature = vi.fn(async () => {});
  const listener = vi.fn(async () => ({ state: "Loopback only", pid: signedOwner.pid }));
  const discover = vi.fn(async () => {});
  const start = vi.fn(() => child);
  const supervisor = createParityLaunchSupervisor({ identity, verifySignature, listener, discover, start, status, ...overrides });
  const latest = () => status.mock.lastCall?.[0];
  return { child, status, identity, verifySignature, listener, discover, start, supervisor, latest };
}

describe("Codex HUD launch supervisor", () => {
  it("preserves existing and newly launched ordinary instances with unverified idle state", async () => {
    const { supervisor, start, listener, latest } = harness({
      identity: async pid => ({ ...signedOwner, pid, port: null }),
    });
    await supervisor.update([101]);
    expect(latest()).toEqual({ state: "ordinary-instance", pid: 101, source: "existing" });
    await supervisor.update([]);
    await supervisor.update([102]);
    expect(latest()).toEqual({ state: "idle-unverified", pid: 102, source: "launch" });
    expect(listener).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("attaches once to an already-running verified debugger and stops only its injector when Codex leaves", async () => {
    const { supervisor, discover, start, child, latest } = harness();
    await supervisor.update([101]);
    child.emit("spawn");
    expect(latest()).toEqual({ state: "injector-started", pid: 101, source: "existing" });
    await supervisor.update([101]);
    expect(discover).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledExactlyOnceWith(signedOwner);
    await supervisor.update([]);
    expect(child.kill).toHaveBeenCalledExactlyOnceWith("SIGTERM");
    expect(latest()).toEqual({ state: "waiting" });
    child.emit("exit", 0);
    expect(latest()).toEqual({ state: "waiting" });
  });

  it.each([
    ["a different bundle", { identity: async () => ({ ...signedOwner, executable: "/Applications/Codex.app/Contents/MacOS/Codex" }) }],
    ["an invalid process signature", { verifySignature: async () => { throw new Error("unsigned"); } }],
    ["a different listener owner", { listener: async () => ({ state: "Loopback only", pid: 102 }) }],
    ["an unverified socket", { discover: async () => { throw new Error("socket owner changed"); } }],
  ])("leaves the debugger untouched for %s", async (_, overrides) => {
    const { supervisor, start } = harness(overrides);
    await supervisor.update([101]);
    expect(start).not.toHaveBeenCalled();
  });

  it("allows a fresh debug launch time to establish its listener", async () => {
    const listener = vi.fn()
      .mockResolvedValueOnce({ state: "No listener" })
      .mockResolvedValueOnce({ state: "Loopback only", pid: 101 });
    const wait = vi.fn(async () => {});
    const { supervisor, start, child, latest } = harness({ listener, wait });
    await supervisor.update([]);
    await supervisor.update([101]);
    child.emit("spawn");
    expect(wait).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledExactlyOnceWith(signedOwner);
    expect(latest()).toEqual({ state: "injector-started", pid: 101, source: "launch" });
  });

  it("does not wait for an existing app to open a listener", async () => {
    const listener = vi.fn(async () => ({ state: "No listener" }));
    const wait = vi.fn(async () => {});
    const { supervisor, start, latest } = harness({ listener, wait });
    await supervisor.update([101]);
    expect(listener).toHaveBeenCalledOnce();
    expect(wait).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(latest()).toEqual({ state: "debugger-unverified", pid: 101, source: "existing" });
  });

  it("leaves multiple instances alone until only one remains", async () => {
    const { supervisor, identity, start, latest } = harness();
    await supervisor.update([101, 102]);
    expect(latest()).toEqual({ state: "multiple-instances" });
    expect(identity).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    await supervisor.update([101]);
    expect(start).toHaveBeenCalledExactlyOnceWith(signedOwner);
  });

  it("does not retry an injector exit while the same application is still open", async () => {
    const { supervisor, child, start, latest } = harness();
    await supervisor.update([101]);
    child.emit("spawn");
    child.emit("exit", 1);
    await supervisor.update([101]);
    expect(start).toHaveBeenCalledOnce();
    expect(latest()).toEqual({ state: "injector-stopped", pid: 101, source: "existing" });
  });

  it("never starts an injector after the app leaves during debugger verification", async () => {
    const discover = vi.fn();
    let finishDiscovery;
    discover.mockReturnValue(new Promise(resolve => { finishDiscovery = resolve; }));
    const { supervisor, start, latest } = harness({ discover });
    const detecting = supervisor.update([101]);
    await vi.waitFor(() => expect(discover).toHaveBeenCalledOnce());
    await supervisor.update([]);
    finishDiscovery();
    await detecting;
    expect(start).not.toHaveBeenCalled();
    expect(latest()).toEqual({ state: "waiting" });
  });

  it("stops when the signed process identity changes during socket verification", async () => {
    const identity = vi.fn()
      .mockResolvedValueOnce(signedOwner)
      .mockResolvedValue({ ...signedOwner, started: "Wed Dec 2 09:00:01 2026" });
    const { supervisor, start, latest } = harness({ identity });
    await supervisor.update([101]);
    expect(start).not.toHaveBeenCalled();
    expect(latest()).toEqual({ state: "debugger-unverified", pid: 101, source: "existing" });
  });
});
