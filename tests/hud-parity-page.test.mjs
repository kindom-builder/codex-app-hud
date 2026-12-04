import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { makeParityRenderer, parityIdentity } from "../src/injector/parity-page.mjs";

const first = "11111111-1111-1111-1111-111111111111";
const second = "22222222-2222-2222-2222-222222222222";
const composerSelector = "[data-composer-body][data-composer-layout]";
const previewToggle = '[data-app-shell-workspace-layout-toggle="right-panel"][aria-pressed="true"]';
const previewComposer = '[data-floating-chat-surface] [data-right-panel-composer-overlay-content="true"] ' + composerSelector;

function localDocument({ binding, portal, localTurn = false, selected, composer = true } = {}) {
  const portalSelector = ":scope > [data-above-composer-portal][data-above-composer-conversation-id]";
  const matches = {
    [composerSelector]: composer ? [{
      getClientRects: () => [1],
      querySelectorAll: () => binding ? [{ getAttribute: () => binding }] : [],
      closest: selector => {
        if (selector === "[data-codex-composer-root]") {
          return { querySelector: query => portal && query === portalSelector ? { getAttribute: () => portal } : null };
        }
        if (selector === '[data-includes-composer="true"]' || selector === "[data-includes-composer]") {
          return { querySelector: query => localTurn && query === "[data-local-conversation-user-anchor]" ? {} : null };
        }
        return null;
      },
    }] : [],
    '[data-app-action-sidebar-thread-id][aria-current="page"]': selected
      ? [{ getAttribute: () => selected }] : [],
  };
  return { querySelectorAll: selector => matches[selector] ?? [] };
}

function fullPreview({ overlay = true, visible = true, selected, hasLocalTranscript = true } = {}) {
  const background = localDocument({ portal: second, localTurn: true }).querySelectorAll(composerSelector)[0];
  background.getClientRects = () => [];
  const floating = localDocument({ portal: first }).querySelectorAll(composerSelector)[0];
  if (!visible) floating.getClientRects = () => [];
  const floatingClosest = floating.closest;
  floating.closest = selector => selector === "[data-floating-chat-surface]" ? {
    querySelector: query => hasLocalTranscript && query === "[data-includes-composer] [data-local-conversation-user-anchor]" ? {} : null,
  } : floatingClosest(selector);
  const workspace = { querySelectorAll: selector => selector === composerSelector ? [background] : [] };
  const activePage = { querySelectorAll: () => [] };
  const toggle = {
    getClientRects: () => [1],
    closest: selector => {
      if (selector === '[data-app-shell-workspace="true"]') return workspace;
      return selector === '[data-app-shell-active-page="true"]' ? activePage : null;
    },
  };
  const document = localDocument({ selected, composer: false });
  return {
    querySelectorAll(selector) {
      if (selector === previewToggle) return [toggle];
      if (selector === previewComposer) return overlay ? [floating] : [];
      if (selector === composerSelector) return overlay ? [background, floating] : [background];
      return document.querySelectorAll(selector);
    },
  };
}

function windowFixture(path, initialDocument) {
  let location = new URL(path, "app://-");
  let document = initialDocument;
  let active = true;
  const window = { paint: null };
  return {
    window,
    client: {
      active: () => active,
      call: vi.fn(async (_method, { expression }) => {
        const value = runInNewContext(expression, { window, location, document, URLSearchParams });
        return { result: { value } };
      }),
    },
    navigate(path, nextDocument) {
      location = new URL(path, "app://-");
      document = nextDocument;
    },
    disconnect() { active = false; },
  };
}

const paintSource = "window.paint = view; return { attached: true, open: true };";
const metrics = totalTokens => ({ status: "ready", metrics: { totalTokens } });

describe("Codex composer identity", () => {
  it("uses the current local route or active sidebar ID, never boot-time route seeds", () => {
    expect(parityIdentity(new URL("app://-/index.html#/local/" + first), localDocument()))
      .toEqual({ threadId: first, conflicted: false });
    expect(parityIdentity(new URL("app://-/index.html?initialRoute=/local/" + first),
      localDocument({ selected: "local:" + second })))
      .toEqual({ threadId: second, conflicted: false });
    expect(parityIdentity(new URL("app://-/index.html?initialRoute=/local/" + first), localDocument()))
      .toEqual({ threadId: null, conflicted: false });
  });

  it("supports a detached composer binding without a sidebar", () => {
    const location = new URL("app://-/detached-window.html?initialRoute=/detached-window");
    expect(parityIdentity(location, localDocument({ binding: first })))
      .toEqual({ threadId: first, conflicted: false });
  });

  it("binds the active desktop composer even when the sidebar still points to a draft", () => {
    const location = new URL("app://-/index.html");
    expect(parityIdentity(location, localDocument({
      portal: first, localTurn: true, selected: "local:client-new-thread:" + second,
    }))).toEqual({ threadId: first, conflicted: false });
  });

  it("ignores a portal without local conversation evidence and rejects conflicting identities", () => {
    const location = new URL("app://-/index.html");
    expect(parityIdentity(location, localDocument({ portal: first })))
      .toEqual({ threadId: null, conflicted: false });
    expect(parityIdentity(location, localDocument({ portal: first, localTurn: true, selected: "local:" + second })))
      .toEqual({ threadId: null, conflicted: true });
    expect(parityIdentity(location, localDocument({
      portal: "client-new-thread:" + second, selected: "local:" + first,
    }))).toEqual({ threadId: null, conflicted: true });
  });

  it("resolves the preview's floating chat even when a different workspace chat stays mounted", () => {
    const location = new URL("app://-/index.html");
    for (const visible of [false, true]) {
      const document = fullPreview({ visible, selected: "local:client-new-thread:" + second });
      expect(parityIdentity(location, document)).toEqual({ threadId: first, conflicted: false });
    }
  });

  it("leaves unbound previews empty and rejects conflicting thread evidence", () => {
    const location = new URL("app://-/index.html");
    expect(parityIdentity(location, fullPreview({ overlay: false }))).toEqual({ threadId: null, conflicted: false });
    expect(parityIdentity(location, fullPreview({ hasLocalTranscript: false }))).toEqual({ threadId: null, conflicted: false });
    expect(parityIdentity(location, fullPreview({ selected: "local:" + second })))
      .toEqual({ threadId: null, conflicted: true });
  });

  it("drops conflicted and transitioning sessions instead of leaking old metrics", () => {
    const location = new URL("app://-/index.html#/local/" + first);
    expect(parityIdentity(location, localDocument({ binding: second })))
      .toEqual({ threadId: null, conflicted: true });
    expect(parityIdentity(location, localDocument({ binding: "client-new-thread:" + second })))
      .toEqual({ threadId: null, conflicted: true });
  });

  it("does not resolve an external origin, background avatar or remote thread", () => {
    const selector = localDocument({ binding: first });
    for (const url of ["https://example.test/index.html", "app://-/index.html?initialRoute=/avatar-overlay",
      "app://-/index.html#/local/" + first + "?hostId=remote"]) {
      expect(parityIdentity(new URL(url), selector)).toBeNull();
    }
    expect(parityIdentity(new URL("app://-/index.html"), localDocument({ selected: "ssh:remote:" + first }))).toBeNull();
  });
});

describe("verified parity renderer", () => {
  it("paints each authenticated page independently and keeps a draft empty", async () => {
    const a = windowFixture("/index.html#/local/" + first, localDocument());
    const b = windowFixture("/detached-window.html", localDocument({ binding: second }));
    const draft = windowFixture("/index.html", localDocument({ binding: "client-new-thread:" + first }));
    const readStats = vi.fn(id => metrics(id === first ? 1 : 2));
    const render = makeParityRenderer({ source: paintSource, readStats });
    await Promise.all([render(a.client), render(b.client), render(draft.client)]);
    expect(a.window.paint).toMatchObject({ threadId: first, metrics: { totalTokens: 1 } });
    expect(b.window.paint).toMatchObject({ threadId: second, metrics: { totalTokens: 2 } });
    expect(draft.window.paint).toMatchObject({ threadId: null, status: "empty", metrics: null });
    expect(readStats).toHaveBeenCalledTimes(2);
  });

  it("rechecks the page identity immediately before evaluating a snapshot", async () => {
    const target = windowFixture("/index.html#/local/" + first, localDocument());
    const render = makeParityRenderer({ source: paintSource, readStats: () => {
      target.navigate("/index.html#/local/" + second, localDocument());
      return metrics(137);
    } });
    expect(await render(target.client)).toBeNull();
    expect(target.window.paint).toBeNull();
  });

  it("never evaluates the snapshot after the authenticated debugger is lost", async () => {
    const target = windowFixture("/index.html#/local/" + first, localDocument());
    const render = makeParityRenderer({ source: paintSource, readStats: () => {
      target.disconnect();
      return metrics(4);
    } });
    expect(await render(target.client)).toBeNull();
    expect(target.client.call).toHaveBeenCalledTimes(1);
    expect(target.window.paint).toBeNull();
  });
});
