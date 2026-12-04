import { createHash } from "node:crypto";
import { Duplex } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  CODEX_REQUIREMENT, VerifiedDebuggerAgent, authenticateSocket, debuggerUrl, listDebugTargets, parseDebugPort,
} from "../src/injector/cdp-transport.mjs";
import { connectCdp, renderPage } from "../src/injector/inject.mjs";

const port = 9223;
const pid = 123;
const executable = "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT";
const command = executable + " --remote-debugging-port=9223";
const reverse = "n127.0.0.1:9223->127.0.0.1:51370\n";
const target = { id: "test-page", webSocketDebuggerUrl: "ws://127.0.0.1:9223/devtools/page/test-page" };
const codexOwner = { pid, executable, started: "Wed Dec 2 14:23:00 2026", port };
const sharedListener = "p123\nf18\nd0xa013\nn127.0.0.1:9223\np321\nf18\nd0xa013\nn127.0.0.1:9223\n";

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function system({ listener, established, sign, readback, processLine, uid = process.getuid() } = {}) {
  let establishedReads = 0;
  return vi.fn(async (file, args) => {
    if (file === "/usr/sbin/lsof") {
      if (args.includes("-sTCP:LISTEN")) return { stdout: listener ?? "p123\nf18\nn127.0.0.1:9223\n" };
      expect(args).toEqual(["-nP", "-a", "-i4TCP:9223", "-sTCP:ESTABLISHED", "-Fpn"]);
      const read = establishedReads++;
      if (read === 1) await readback?.();
      const supplied = established?.[read];
      return { stdout: supplied ?? "p456\nf21\nn127.0.0.1:51370->127.0.0.1:9223\np123\nf19\n" + reverse };
    }
    if (file === "/usr/bin/codesign") {
      expect(args).toEqual(["--verify", "-R=" + CODEX_REQUIREMENT, "123"]);
      await sign?.();
      return { stdout: "" };
    }
    expect(file).toBe("/bin/ps");
    return { stdout: `123 ${uid} Wed Dec  2 14:23:00 2026 ${processLine ?? command}\n` };
  });
}

// In-memory stream for the normal HTTP and WebSocket handshakes. The test
// requests go through the real Agent and protocol clients without a listener.
class MemorySocket extends Duplex {
  localAddress = "127.0.0.1";
  remoteAddress = "127.0.0.1";
  localPort = 51370;
  remotePort = port;
  wire = "";
  answered = false;

  constructor(status = 200) {
    super();
    this.status = status;
  }

  _read() {}
  setTimeout() { return this; }
  setNoDelay() { return this; }
  setKeepAlive() { return this; }
  ref() {}
  unref() {}
  _write(chunk, _encoding, callback) {
    this.wire += chunk.toString();
    callback();
    if (this.answered || !this.wire.includes("\r\n\r\n")) return;
    this.answered = true;
    const key = this.wire.match(/Sec-WebSocket-Key: ([^\r]+)/i)?.[1];
    if (this.status === 302) {
      this.push("HTTP/1.1 302 Found\r\nLocation: /another-path\r\nContent-Length: 0\r\n\r\n");
    } else if (key) {
      const accepted = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
      this.push("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: " + accepted + "\r\n\r\n");
    } else {
      this.push("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 2\r\n\r\n[]");
    }
  }
}

function dial(socket) {
  return vi.fn(() => {
    queueMicrotask(() => socket.emit("connect"));
    return socket;
  });
}

describe("actual debugger socket ownership", () => {
  it("authenticates the pinned listener PID and reads back the same reverse endpoint after signing", async () => {
    const run = system();
    const owner = await authenticateSocket(new MemorySocket(), port, run);
    expect(owner).toEqual(codexOwner);
    const steps = run.mock.calls.map(([file, args]) => file.endsWith("/codesign") ? "signed" : args.find(arg => arg.includes("ESTABLISHED")))
      .filter(Boolean);
    expect(steps).toEqual(["-sTCP:ESTABLISHED", "signed", "-sTCP:ESTABLISHED"]);
  });

  it("authenticates a pinned Codex when a helper has inherited the very same listener socket", async () => {
    await expect(authenticateSocket(new MemorySocket(), port, system({ listener: sharedListener }), codexOwner))
      .resolves.toEqual(codexOwner);
  });

  it.each([
    { listener: sharedListener.replace("p321\nf18\nd0xa013", "p321\nf18\nd0xa014") },
    { listener: sharedListener.replace("p321\nf18\nd0xa013", "p321\nf18") },
    { listener: sharedListener + "p321\nf19\nn127.0.0.1:9223\n" },
    { listener: sharedListener.replace("p123", "p192") },
    { listener: sharedListener, established: ["p321\n" + reverse] },
    { listener: sharedListener, established: ["p123\n" + reverse + "p321\n" + reverse] },
  ])("rejects a different listener or an ambiguous receiver despite matching address %#", async (fixture) => {
    await expect(authenticateSocket(new MemorySocket(), port, system(fixture), codexOwner)).rejects.toThrow();
  });

  it("still requires a pinned owner to authenticate a shared listener", async () => {
    await expect(authenticateSocket(new MemorySocket(), port, system({ listener: sharedListener }))).rejects.toThrow();
  });

  it.each([
    { established: ["p123\nn127.0.0.1:9223->127.0.0.1:51371\n"] },
    { established: ["p123\n" + reverse + "p321\n" + reverse] },
    { established: ["p321\n" + reverse] },
    { established: ["p123\n" + reverse, "p321\n" + reverse] },
    { listener: "p123\nn*:9223\n" },
    { sign: () => { throw new Error("signing unavailable"); } },
    { processLine: executable + " Helper --remote-debugging-port=9223" },
    { uid: process.getuid() + 1 },
  ])("fails closed for unsupported ownership or identity %#", async (fixture) => {
    await expect(authenticateSocket(new MemorySocket(), port, system(fixture))).rejects.toThrow();
  });

  it("rejects destination, process and port ambiguity", async () => {
    const socket = new MemorySocket();
    socket.remoteAddress = "::1";
    const run = system();
    await expect(authenticateSocket(socket, port, run)).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
    expect(parseDebugPort(command + " --remote-debugging-port=9224")).toBeNull();
    expect(parseDebugPort(command + "\n" + command)).toBeNull();
    expect(parseDebugPort(command.replace("9223", "65536"))).toBeNull();
    expect(debuggerUrl(target.webSocketDebuggerUrl + "?other", port, target.id)).toBeNull();
    expect(debuggerUrl(target.webSocketDebuggerUrl.replace("9223", "9224"), port, target.id)).toBeNull();
  });

  it("destroys a socket when validation times out before any HTTP bytes are sent", async () => {
    const socket = new MemorySocket();
    const agent = new VerifiedDebuggerAgent(port, { dial: dial(socket), run: () => new Promise(() => {}), timeout: 30 });
    await expect(listDebugTargets(agent)).rejects.toThrow();
    expect(socket.wire).toBe("");
    expect(socket.destroyed).toBe(true);
    expect(agent.active).toBe(false);
  });
});

describe("the shared HTTP and WebSocket gate", () => {
  it("blocks discovery until signing and readback finish", async () => {
    const socket = new MemorySocket();
    const signing = deferred();
    const entered = deferred();
    const checking = deferred();
    const readback = deferred();
    const agent = new VerifiedDebuggerAgent(port, { dial: dial(socket), run: system({
      sign: () => { entered.resolve(); return signing.promise; },
      readback: () => { checking.resolve(); return readback.promise; },
    }) });
    try {
      const result = listDebugTargets(agent);
      await entered.promise;
      expect(socket.wire).toBe("");
      signing.resolve();
      await checking.promise;
      expect(socket.wire).toBe("");
      readback.resolve();
      await expect(result).resolves.toEqual([]);
      expect(socket.wire).toMatch(/^GET \/json\/list HTTP\/1\.1/);
    } finally { agent.destroy(); }
  });

  it.each([
    [listDebugTargets, "/json/list"],
    [agent => connectCdp(agent, target), "/devtools/page/test-page"],
  ])("does not make a follow-up request for a redirect via %s", async (request, path) => {
    const socket = new MemorySocket(302);
    const connect = dial(socket);
    const agent = new VerifiedDebuggerAgent(port, { dial: connect, run: system() });
    try {
      await expect(request(agent)).rejects.toThrow();
      expect(connect).toHaveBeenCalledTimes(1);
      expect(socket.wire.startsWith("GET " + path + " HTTP/1.1")).toBe(true);
    } finally { agent.destroy(); }
  });

  it("blocks the real ws upgrade until signing, then invalidates the client when rechecking fails", async () => {
    const socket = new MemorySocket();
    const signing = deferred();
    const entered = deferred();
    let valid = true;
    const agent = new VerifiedDebuggerAgent(port, { dial: dial(socket), run: system({
      sign: () => {
        if (!valid) throw new Error();
        entered.resolve();
        return signing.promise;
      },
    }) });
    try {
      const result = connectCdp(agent, target);
      await entered.promise;
      expect(socket.wire).toBe("");
      signing.resolve();
      const client = await result;
      expect(socket.wire).toMatch(/^GET \/devtools\/page\/test-page HTTP\/1\.1/);
      expect(client.active()).toBe(true);
      valid = false;
      expect(await client.recheck()).toBe(false);
      const upgrade = socket.wire;
      await expect(client.call("Runtime.enable")).rejects.toThrow();
      expect(socket.wire).toBe(upgrade);
      expect(socket.destroyed).toBe(true);
    } finally { agent.destroy(); }
  });

  it("discards a render suspended on local data after its connection is invalidated", async () => {
    const data = deferred();
    const entered = deferred();
    let active = true;
    const client = { active: () => active, call: vi.fn(async () => ({ result: { value: {
      primaryCount: 1, activeFound: true, threadId: "fixture",
    } } })) };
    const result = renderPage(client, () => { entered.resolve(); return data.promise; });
    await entered.promise;
    active = false;
    data.resolve({ noteKey: "fixture" });
    await expect(result).resolves.toBeNull();
    expect(client.call).toHaveBeenCalledTimes(1);
    expect(client.centerThreadKey).toBeUndefined();
  });
});
