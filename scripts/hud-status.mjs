import { readFileSync } from "node:fs";
import { healthPath } from "../src/shared/paths.mjs";

const knownStates = new Set(["starting", "healthy", "idle", "broken", "no-window"]);
const maxAgeMs = 120_000;
let status = { state: "unknown", attached: false };

try {
  const health = JSON.parse(readFileSync(healthPath, "utf8"));
  const updated = Date.parse(health?.updatedAt);
  if (Number.isFinite(updated) && knownStates.has(health?.state)) {
    const age = Date.now() - updated;
    const fresh = age >= 0 && age <= maxAgeMs;
    status = {
      state: fresh ? health.state : "stale",
      attached: fresh && health.hud?.attached === true,
      updatedAt: new Date(updated).toISOString(),
    };
  }
} catch {
  // The status file may be absent or in the middle of a daemon write.
}

console.log(JSON.stringify(status));
