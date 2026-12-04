import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

import {
  ACTIVE_THREAD_EXPR,
  CODEX_ROW_SEP,
  classifyHealth,
  parseDebugPort,
  parseSidebarThreadId,
  parseThreadRow,
  workspaceLabel,
} from "../src/injector/inject.mjs";
import { classifyBindingConfidence } from "../src/injector/bind-worktrees.mjs";

describe("active chat probe", () => {
  it("uses the chat label when sidebar status text is also present", () => {
    const row = {
      textContent: "Inspect HUD timerWorking nowMore actions",
      getAttribute: name => ({
        "aria-label": "Inspect HUD timer",
        "data-app-action-sidebar-thread-id": "local:client-new-thread:temporary-id",
      })[name],
    };
    const probe = runInNewContext(ACTIVE_THREAD_EXPR, {
      document: {
        querySelector: selector => selector.startsWith("[data-app-action-sidebar-thread-id]") ? row : null,
        querySelectorAll: () => [],
      },
      location: { pathname: "/index.html", search: "", hash: "" },
      URLSearchParams,
    });

    expect(probe).toMatchObject({ isNew: true, activeTitle: "Inspect HUD timer" });
  });
});

describe("classifyHealth", () => {
  it("healthy when the selector finds threads and an active one", () => {
    expect(classifyHealth({ primaryCount: 6, activeFound: true, hasNav: true }).state).toBe("healthy");
  });

  it("idle when the selector works but nothing is selected (benign)", () => {
    expect(classifyHealth({ primaryCount: 6, activeFound: false, hasNav: true }).state).toBe("idle");
  });

  it("no-window on a non-conversation view with no sidebar signals (e.g. settings page)", () => {
    // settings page: has its own nav, but no conversation-sidebar attributes
    expect(
      classifyHealth({ primaryCount: 0, activeFound: false, alt: { ariaCurrentPage: 1, threadAttrLike: 0, dataThreadAny: 0 } })
        .state,
    ).toBe("no-window");
  });

  it("broken when the conversation sidebar is present (project rows) but thread-id vanished", () => {
    const h = classifyHealth({
      primaryCount: 0,
      activeFound: false,
      alt: { ariaCurrentPage: 1, threadAttrLike: 2, dataThreadAny: 0 },
    });
    expect(h.state).toBe("broken");
    expect(h.hints).toEqual({ ariaCurrentPage: 1, threadAttrLike: 2, dataThreadAny: 0 });
  });

  it("broken when generic data-thread-id rows exist but the primary attribute is gone", () => {
    expect(
      classifyHealth({ primaryCount: 0, activeFound: false, alt: { threadAttrLike: 0, dataThreadAny: 5 } }).state,
    ).toBe("broken");
  });

  it("no-window for an undefined probe (page unreachable)", () => {
    expect(classifyHealth(undefined).state).toBe("no-window");
  });
});

describe("parseThreadRow", () => {
  it("splits cwd, title, and updatedMs on the delimiter", () => {
    const row = `/Users/alex/projects/app${CODEX_ROW_SEP}Fix the thing${CODEX_ROW_SEP}1787900000000`;
    expect(parseThreadRow(row)).toEqual({ cwd: "/Users/alex/projects/app", title: "Fix the thing", updatedMs: 1787900000000 });
  });

  it("tolerates a missing timestamp (updatedMs null)", () => {
    const row = `/p${CODEX_ROW_SEP}Fix${CODEX_ROW_SEP}`;
    expect(parseThreadRow(row)).toEqual({ cwd: "/p", title: "Fix", updatedMs: null });
  });

  it("does not glue the title onto the path (the separator bug)", () => {
    const row = `/Users/alex/.codex/worktrees/67aa/demo-app${CODEX_ROW_SEP}实现登录功能`;
    const { cwd } = parseThreadRow(row);
    expect(cwd).toBe("/Users/alex/.codex/worktrees/67aa/demo-app");
    expect(cwd).not.toContain("登录");
  });

  it("truncates an over-long title (first_user_message fallback)", () => {
    const long = "x".repeat(200);
    const { title } = parseThreadRow(`/p${CODEX_ROW_SEP}${long}`);
    expect(title.length).toBeLessThanOrEqual(80);
    expect(title.endsWith("…")).toBe(true);
  });

  it("keeps only the first line of the title", () => {
    expect(parseThreadRow(`/p${CODEX_ROW_SEP}line one\nline two`).title).toBe("line one");
  });

  it("returns null for empty input", () => {
    expect(parseThreadRow("")).toBeNull();
  });
});

describe("parseSidebarThreadId", () => {
  it("strips the local: prefix for a saved thread", () => {
    expect(parseSidebarThreadId("local:01a04770-5a5b-7520-8")).toEqual({
      threadId: "01a04770-5a5b-7520-8",
      isNew: false,
    });
  });

  it("handles the stacked local:client-new-thread: prefix for a new conversation", () => {
    expect(parseSidebarThreadId("local:client-new-thread:bf0baa03-f2c9-4a67")).toEqual({
      threadId: "bf0baa03-f2c9-4a67",
      isNew: true,
    });
  });

  it("returns nulls for empty input", () => {
    expect(parseSidebarThreadId(null)).toEqual({ threadId: null, isNew: false });
  });
});

describe("classifyBindingConfidence", () => {
  // calibrated against real rollout data
  it("high when a worktree clearly dominates and was touched last (clear winner)", () => {
    expect(classifyBindingConfidence({ topName: "checkout-flow", topCount: 2356, secondCount: 25, lastName: "checkout-flow", outputExists: true })).toBe("high");
  });

  it("low when the top count is small even if it leads and is last (research-thread noise)", () => {
    expect(classifyBindingConfidence({ topName: "config-cleanup", topCount: 98, secondCount: 8, lastName: "config-cleanup", outputExists: true })).toBe("low");
  });

  it("low when the last-touched worktree disagrees with the leader (last disagrees)", () => {
    expect(classifyBindingConfidence({ topName: "feature-a", topCount: 48, secondCount: 23, lastName: "feature-b", outputExists: true })).toBe("low");
  });

  it("low when a big leader has no clear dominance over the runner-up", () => {
    expect(classifyBindingConfidence({ topName: "a", topCount: 600, secondCount: 500, lastName: "a", outputExists: true })).toBe("low");
  });

  it("none when there is no candidate or the output worktree is gone", () => {
    expect(classifyBindingConfidence({ topName: null, outputExists: false })).toBe("none");
    expect(classifyBindingConfidence({ topName: "x", topCount: 9999, secondCount: 0, lastName: "x", outputExists: false })).toBe("none");
  });
});

describe("parseDebugPort", () => {
  it("finds the port on the ChatGPT app's own process line", () => {
    const ps = [
      "/usr/sbin/distnoted agent",
      "/Applications/ChatGPT.app/Contents/MacOS/ChatGPT --remote-debugging-port=9224",
      "node inject.mjs --port 9223",
    ].join("\n");
    expect(parseDebugPort(ps)).toBe(9224);
  });

  it("ignores OTHER apps carrying the same flag (Chrome, unrelated Electron)", () => {
    const ps = [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9222",
      "/Applications/Slack.app/Contents/MacOS/Slack --remote-debugging-port=9333",
    ].join("\n");
    expect(parseDebugPort(ps)).toBeNull();
  });

  it("returns null when the app runs flagless or output is empty", () => {
    expect(parseDebugPort("/Applications/ChatGPT.app/Contents/MacOS/ChatGPT")).toBeNull();
    expect(parseDebugPort("")).toBeNull();
    expect(parseDebugPort(null)).toBeNull();
  });
});

describe("workspaceLabel", () => {
  it("shows Codex worktrees as '<repo> (<id>)' (Fork-style)", () => {
    expect(workspaceLabel("/Users/alex/.codex/worktrees/67aa/demo-app")).toBe("demo-app (67aa)");
    expect(workspaceLabel("/Users/alex/.codex/worktrees/55a1/demo-app")).toBe("demo-app (55a1)");
  });

  it("shows the leaf name for a plain project dir", () => {
    expect(workspaceLabel("/Users/alex/projects/codex-app-hud")).toBe("codex-app-hud");
  });

  it("shows the leaf for a worktree dir that has no nested repo segment", () => {
    expect(workspaceLabel("/Users/alex/.codex/worktrees/user-auth")).toBe("user-auth");
  });

  it("returns null for null", () => {
    expect(workspaceLabel(null)).toBeNull();
  });
});
