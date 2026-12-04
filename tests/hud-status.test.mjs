import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../scripts/hud-status.mjs", import.meta.url));
let directory;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "hud-status-test-"));
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function readStatus(snapshot) {
  if (snapshot) writeFileSync(join(directory, "injector-health.json"), JSON.stringify(snapshot));
  return JSON.parse(execFileSync(process.execPath, [script], {
    encoding: "utf8",
    env: { ...process.env, CODEX_APP_HUD_DATA: join(directory, "sessions.json") },
  }));
}

describe("plugin HUD status command", () => {
  it("reports only the status and attachment from a fresh snapshot", () => {
    const updatedAt = new Date().toISOString();
    expect(readStatus({
      state: "healthy",
      updatedAt,
      hud: { attached: true, title: "Private chat" },
      hints: { privatePath: "/var/private" },
    })).toEqual({ state: "healthy", attached: true, updatedAt });
  });

  it("reports stale snapshots without carrying forward their attachment", () => {
    const updatedAt = new Date(Date.now() - 300_000).toISOString();
    expect(readStatus({ state: "healthy", updatedAt, hud: { attached: true } }))
      .toEqual({ state: "stale", attached: false, updatedAt });
  });

  it("handles missing status before first launch", () => {
    expect(readStatus()).toEqual({ state: "unknown", attached: false });
  });
});
