import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // only this repo's suite — never test copies inside .claude/worktrees etc.
    include: ["tests/**/*.test.mjs"],
  },
});
