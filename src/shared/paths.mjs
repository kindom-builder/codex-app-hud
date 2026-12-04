// Data-directory resolution shared by every entrypoint (daemon, binder, MCP
// server), including a one-time migration from the project's former name.
//
// Precedence: CODEX_APP_HUD_DATA > CODEX_BETTER_TABS_DATA (legacy, still
// honored) > ~/.codex-app-hud/sessions.json

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const NEW_DIR = join(homedir(), ".codex-app-hud");
const OLD_DIR = join(homedir(), ".codex-better-tabs");

const envData = process.env.CODEX_APP_HUD_DATA ?? process.env.CODEX_BETTER_TABS_DATA ?? null;

export const dataDir = envData ? dirname(envData) : NEW_DIR;
export const storePath = envData ?? join(NEW_DIR, "sessions.json");
export const notesPath = join(dataDir, "notes.json");
export const healthPath = join(dataDir, "injector-health.json");

// Copy the old dir's files into the new one, once (only when the new dir does
// not exist yet). The old dir is left untouched so a rollback stays possible.
export function migrateLegacyData() {
  if (envData) return; // explicit override — never second-guess it
  if (existsSync(NEW_DIR) || !existsSync(OLD_DIR)) return;
  try {
    mkdirSync(NEW_DIR, { recursive: true, mode: 0o700 });
    for (const f of ["sessions.json", "notes.json", "injector-health.json"]) {
      const src = join(OLD_DIR, f);
      if (existsSync(src)) writeFileSync(join(NEW_DIR, f), readFileSync(src), { flag: "wx", mode: 0o600 });
    }
    console.error(`[data] migrated ${OLD_DIR} → ${NEW_DIR} (old dir left untouched)`);
  } catch {
    console.error("[data] legacy migration could not be completed");
  }
}
