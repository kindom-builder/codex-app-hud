import { execFile } from "node:child_process";
import { Agent, get } from "node:http";
import { createConnection } from "node:net";
import { promisify } from "node:util";
import WebSocket from "ws";

export const LOOPBACK = "127.0.0.1";
export const DEFAULT_PORT = 9223;
export const CODEX_REQUIREMENT =
  'anchor apple generic and identifier "com.openai.codex" and certificate leaf[subject.OU] = "2DC432GLL2"';
export const CODEX_APPS = [
  { bundle: "/Applications/ChatGPT.app", executable: "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT" },
  { bundle: "/Applications/Codex.app", executable: "/Applications/Codex.app/Contents/MacOS/Codex" },
];
const TRUST_TIMEOUT = 3500;
const MAX_RESPONSE = 1024 * 1024;
const exec = promisify(execFile);

export function runSystem(file, args) {
  return exec(file, args, {
    timeout: 1200, killSignal: "SIGKILL", maxBuffer: 1024 * 1024, env: { ...process.env, LC_ALL: "C" },
  });
}

export function parsePort(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  return /^[1-9][0-9]{0,4}$/.test(value) && Number(value) <= 65535 ? Number(value) : null;
}

function mainProcess(command) {
  return CODEX_APPS.find(({ executable }) => command === executable || command.startsWith(executable + " --"));
}

function commandPort(command) {
  const flags = [...command.matchAll(/(?:^|\s)--remote-debugging-port(?==|\s|$)(?:=(\S+))?/g)];
  return flags.length === 1 ? parsePort(flags[0][1]) : null;
}

export function parseDebugPort(psOutput) {
  const main = (psOutput ?? "").split("\n").map(line => line.trim()).filter(mainProcess);
  return main.length === 1 ? commandPort(main[0]) : null;
}

export function parseMainIdentity(psOutput, pid) {
  const match = psOutput.trim().match(/^(\d+)\s+(\d+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+([^\r\n]+)$/);
  if (!match || Number(match[1]) !== pid || Number(match[2]) !== process.getuid()) return null;
  const app = mainProcess(match[4]);
  if (!app) return null;
  return { pid, executable: app.executable, started: match[3].replace(/\s+/g, " "), port: commandPort(match[4]) };
}

export async function readMainIdentity(pid, run = runSystem) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  const { stdout } = await run("/bin/ps", ["-ww", "-p", String(pid), "-o", "pid=,uid=,lstart=,command="]);
  return parseMainIdentity(stdout, pid);
}

export function sameOwner(a, b) {
  return Boolean(a && b && a.pid === b.pid && a.executable === b.executable && a.started === b.started && a.port === b.port);
}

function parseEndpoints(output) {
  let pid = null;
  let socketId = null;
  const endpoints = [];
  for (const line of output.split("\n")) {
    if (line.startsWith("p")) {
      pid = /^[1-9][0-9]*$/.test(line.slice(1)) ? Number(line.slice(1)) : null;
      if (!Number.isSafeInteger(pid)) return [];
      socketId = null;
    } else if (line.startsWith("f")) {
      socketId = null;
    } else if (line.startsWith("d")) {
      const device = line.slice(1);
      socketId = /^0x[0-9a-f]{1,16}$/i.test(device) && !/^0x0+$/i.test(device) ? device.toLowerCase() : null;
    } else if (line.startsWith("n")) {
      if (!pid) return [];
      endpoints.push({ pid, name: line.slice(1), socketId });
    }
  }
  return endpoints;
}

function listenerInfo(output, port, expectedPid) {
  const endpoints = parseEndpoints(output);
  if (!endpoints.length) return { state: "Unavailable" };
  const pid = expectedPid ?? endpoints[0].pid;
  const ownerEndpoints = endpoints.filter(row => row.pid === pid);
  const ipv4 = LOOPBACK + ":" + port;
  const ipv6 = "[::1]:" + port;
  if (!ownerEndpoints.length || endpoints.some(row => row.name !== ipv4 && row.name !== ipv6)) {
    return { state: "Unexpected listener" };
  }
  // A helper can inherit the listening descriptor. A different process must
  // refer to the same kernel socket as the pinned Codex, not just the same port.
  for (const row of endpoints) {
    if (row.pid === pid) continue;
    const shared = expectedPid && row.socketId &&
      ownerEndpoints.some(owner => owner.name === row.name && owner.socketId === row.socketId);
    if (!shared) return { state: "Unexpected listener" };
  }
  return ownerEndpoints.some(row => row.name === ipv4) ? { state: "Loopback only", pid } : { state: "Unavailable" };
}

export function listenerState(output, port) {
  return listenerInfo(output, port).state;
}

export async function inspectListener(port, run = runSystem, expectedPid) {
  if (parsePort(port) !== port) return { state: "Unavailable" };
  try {
    const { stdout } = await run("/usr/sbin/lsof", ["-nP", "-a", "-iTCP:" + port, "-sTCP:LISTEN", "-Fpdn"]);
    return listenerInfo(stdout, port, expectedPid);
  } catch (error) {
    if (error.code === 1 && !error.signal && !error.killed && !error.stdout?.trim() && !error.stderr?.trim()) {
      return { state: "No listener" };
    }
    return { state: "Unavailable" };
  }
}

export function reverseOwner(output, localPort, port) {
  const endpoint = LOOPBACK + ":" + port + "->" + LOOPBACK + ":" + localPort;
  const pids = new Set(parseEndpoints(output).filter(row => row.name === endpoint).map(row => row.pid));
  return pids.size === 1 ? pids.values().next().value : null;
}

export async function authenticateSocket(socket, port, run = runSystem, expected = null) {
  const localPort = socket.localPort;
  function connected() {
    return !socket.destroyed && !socket.readableEnded && !socket.writableEnded &&
      socket.localAddress === LOOPBACK && socket.localPort === localPort && socket.remoteAddress === LOOPBACK &&
      socket.remotePort === port && parsePort(localPort) === localPort && parsePort(port) === port;
  }
  async function ownership() {
    const [listener, connection] = await Promise.all([
      inspectListener(port, run, expected?.pid),
      run("/usr/sbin/lsof", ["-nP", "-a", "-i4TCP:" + port, "-sTCP:ESTABLISHED", "-Fpn"]),
    ]);
    if (listener.state !== "Loopback only" || reverseOwner(connection.stdout, localPort, port) !== listener.pid) {
      throw new Error("Local debugger socket ownership could not be verified");
    }
    return listener.pid;
  }

  if (!connected()) throw new Error("Unexpected local debugger socket endpoints");
  const pid = await ownership();
  const owner = await readMainIdentity(pid, run);
  if (owner?.port !== port || expected && !sameOwner(owner, expected)) {
    throw new Error("Unexpected Codex debugger process");
  }
  await run("/usr/bin/codesign", ["--verify", "-R=" + CODEX_REQUIREMENT, String(pid)]);
  const [after, current] = await Promise.all([ownership(), readMainIdentity(pid, run)]);
  if (!connected() || after !== pid || !sameOwner(current, owner)) {
    throw new Error("Local debugger socket ownership changed during verification");
  }
  return owner;
}

export function debuggerUrl(url, port, targetId) {
  if (parsePort(port) !== port || typeof targetId !== "string" || !/^[\w-]{1,128}$/.test(targetId)) return null;
  const expected = `ws://${LOOPBACK}:${port}/devtools/page/${targetId}`;
  return url === expected ? expected : null;
}

export class VerifiedDebuggerAgent extends Agent {
  constructor(port, { owner = null, run = runSystem, dial = createConnection, timeout = TRUST_TIMEOUT } = {}) {
    super({ keepAlive: false });
    if (parsePort(port) !== port) throw new Error("Invalid local debugger port");
    this.port = port;
    this.owner = owner;
    this.run = run;
    this.dial = dial;
    this.trustTimeout = timeout;
    this.connections = new Set();
    this.verified = new WeakSet();
    this.active = true;
  }

  createConnection(options, callback) {
    if (!this.active || options.host !== LOOPBACK || Number(options.port) !== this.port) {
      callback(new Error("Unexpected local debugger destination"));
      return;
    }

    const socket = this.dial({ host: LOOPBACK, port: this.port, family: 4 });
    this.connections.add(socket);
    socket.pause();
    let done = false;
    const finish = (error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.removeListener("close", onClose);
      socket.removeListener("error", onError);
      if (error) {
        this.destroy();
        callback(error);
      } else {
        this.verified.add(socket);
        callback(null, socket);
        socket.resume();
      }
    };
    const onClose = () => finish(new Error("Local debugger socket closed during verification"));
    const onError = () => finish(new Error("Local debugger socket failed during verification"));
    const timer = setTimeout(() => finish(new Error("Local debugger verification timed out")), this.trustTimeout);
    socket.once("close", () => this.connections.delete(socket));
    socket.once("close", onClose);
    socket.once("error", onError);
    socket.once("connect", async () => {
      try {
        const owner = await authenticateSocket(socket, this.port, this.run, this.owner);
        if (done) return;
        if (!this.active || this.owner && !sameOwner(this.owner, owner)) throw new Error();
        this.owner = owner;
        finish();
      } catch {
        finish(new Error("Local debugger identity verification failed"));
      }
    });
    // The HTTP client receives the socket only through the verified callback.
  }

  owns(socket) {
    return this.active && this.verified.has(socket) && !socket.destroyed && !socket.readableEnded && !socket.writableEnded;
  }

  async recheck(socket) {
    try {
      if (!this.owns(socket)) throw new Error();
      await authenticateSocket(socket, this.port, this.run, this.owner);
      return this.active;
    } catch {
      this.destroy();
      return false;
    }
  }

  destroy() {
    this.active = false;
    for (const socket of this.connections) socket.destroy();
    super.destroy();
  }
}

export function listDebugTargets(agent, request = get) {
  return new Promise((resolve, reject) => {
    const unavailable = () => new Error("Local debugger discovery unavailable");
    const req = request({
      host: LOOPBACK,
      port: agent.port,
      path: "/json/list",
      agent,
      signal: AbortSignal.timeout(TRUST_TIMEOUT + 1500),
    }, response => {
      response.on("error", () => reject(unavailable()));
      if (response.statusCode !== 200) {
        response.destroy();
        reject(unavailable());
        return;
      }
      const chunks = [];
      let size = 0;
      response.on("data", chunk => {
        size += chunk.length;
        if (size > MAX_RESPONSE) {
          response.destroy();
          reject(unavailable());
        } else chunks.push(chunk);
      });
      response.on("end", () => {
        try {
          const targets = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (!Array.isArray(targets)) throw new Error();
          resolve(targets);
        } catch { reject(unavailable()); }
      });
    });
    req.on("error", () => reject(unavailable()));
  });
}

export function openDebugSocket(agent, target, Client = WebSocket) {
  const url = debuggerUrl(target.webSocketDebuggerUrl, agent.port, target.id);
  if (!url) throw new Error("Unexpected local debugger target");
  return new Client(url, {
    agent,
    followRedirects: false,
    handshakeTimeout: TRUST_TIMEOUT + 1500,
    maxPayload: MAX_RESPONSE,
    perMessageDeflate: false,
  });
}
