const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// This function is also serialized into a verified desktop renderer. A
// detached window can expose its ID only on the local conversation composer.
export function parityIdentity(location, document) {
  if (location.protocol !== "app:" || location.hostname !== "-" ||
      !["/index.html", "/detached-window.html"].includes(location.pathname)) {
    return null;
  }

  const canonical = value => {
    const id = value?.replace(/^local:/, "");
    return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id ?? "")
      ? id.toLowerCase() : null;
  };
  const query = new URLSearchParams(location.search);
  const hash = location.hash?.slice(1);
  const route = hash?.startsWith("/") ? hash : query.get("initialRoute");
  const [path, routeQuery] = (route ?? "").split("?");
  const hosts = query.getAll("hostId").concat(new URLSearchParams(routeQuery).getAll("hostId"));
  if (hosts.some(host => host !== "local") || /(?:avatar-overlay|global-dictation|browser-preview)/.test(path)) {
    return null;
  }

  const previewToggles = [...document.querySelectorAll(
    '[data-app-shell-workspace-layout-toggle="right-panel"][aria-pressed="true"]',
  )].filter(element => element.getClientRects().length > 0);
  const page = previewToggles[0]?.closest('[data-app-shell-active-page="true"]');
  if (previewToggles.length && (previewToggles.length !== 1 || !page)) return null;
  const bodySelector = "[data-composer-body][data-composer-layout]";
  const floatingSelector = '[data-floating-chat-surface] [data-right-panel-composer-overlay-content="true"] ' + bodySelector;
  const floating = page ? [...document.querySelectorAll(floatingSelector)] : [];
  const conversationSelector = page ? "[data-includes-composer]" : '[data-includes-composer="true"]';
  // Full preview moves the current conversation into a floating surface.
  // Other workspace pages may keep unrelated, hidden composers mounted.
  const composers = floating.length ? floating : [...(page ?? document).querySelectorAll(bodySelector)]
    .filter(element => page ? element.closest(conversationSelector) : element.getClientRects().length > 0);
  if (composers.length > 1 || (!page && !composers.length)) return null;

  const activeRows = [...document.querySelectorAll('[data-app-action-sidebar-thread-id][aria-current="page"]')];
  const raw = activeRows.length === 1 ? activeRows[0].getAttribute("data-app-action-sidebar-thread-id") : null;
  if (raw?.includes(":") && !raw.startsWith("local:")) return null;

  const composer = composers[0];
  if (!composer) return { threadId: null, conflicted: false };
  const composerBindings = [...composer.querySelectorAll("[data-conversation-id]")]
    .map(element => element.getAttribute("data-conversation-id"));
  const root = composer.closest("[data-codex-composer-root]");
  const portal = root?.querySelector(":scope > [data-above-composer-portal][data-above-composer-conversation-id]");
  const portalBinding = portal?.getAttribute("data-above-composer-conversation-id");
  const conversation = composer.closest(floating.length ? "[data-floating-chat-surface]" : conversationSelector);
  const localAnchor = floating.length
    ? "[data-includes-composer] [data-local-conversation-user-anchor]"
    : "[data-local-conversation-user-anchor]";
  const portalId = conversation?.querySelector(localAnchor) ? canonical(portalBinding) : null;
  if (floating.length && !portalId) return { threadId: null, conflicted: false };
  const activeLocal = raw?.startsWith("local:") ? canonical(raw) : null;
  const routeId = canonical(path.match(/^\/local\/([^/?#]+)\/?$/)?.[1]);
  const explicitRoute = hash?.startsWith("/") ? routeId : null;
  const current = new Set([...composerBindings.map(canonical), portalId, activeLocal, explicitRoute].filter(Boolean));
  // A verified local composer can outlive the sidebar row of a discarded draft.
  const isDraft = [...composerBindings, portalBinding, portalId ? null : raw]
    .some(value => /^(?:local:)?client-new-thread:/.test(value ?? ""));
  const conflicted = current.size > 1 || (isDraft && current.size > 0);
  return { threadId: conflicted ? null : (current.values().next().value ?? null), conflicted };
}

const identitySource = "(" + parityIdentity.toString() + ")(location, document)";
const allowedDocument = 'location.protocol === "app:" && location.hostname === "-" && ' +
  '["/index.html", "/detached-window.html"].includes(location.pathname)';
export const disposeParity = "(" + allowedDocument + ") && window.__codexParityHud?.dispose?.()";
export const detachParity = "(" + allowedDocument + ") && (() => {" +
  "window.__codexParityObserver?.dispose?.(); window.__codexParityHud?.dispose?.();" +
  "})()";

// The binding payload is deliberately constant. It carries no titles,
// transcript text, URLs or commands outside the page.
export const observeParity = `
(() => {
  if (!(${allowedDocument})) return;
  if (window.__codexParityObserver) {
    window.__codexParityObserver.renew();
    return;
  }
  let previous;
  let lease;
  const update = () => {
    const here = ${identitySource};
    const key = here ? (here.conflicted ? "conflict" : here.threadId || "draft") : "unavailable";
    if (key === previous) return;
    previous = key;
    if (here && !here.conflicted) {
      window.__codexParityHud?.update?.({threadId: here.threadId, status: "loading", metrics: null});
    } else {
      ${disposeParity};
    }
    try { window.cbtParityNotify("refresh"); } catch {}
  };
  const observer = new MutationObserver(update);
  const dispose = () => {
    clearTimeout(lease);
    observer.disconnect();
    window.removeEventListener("popstate", update);
    window.removeEventListener("hashchange", update);
    delete window.__codexParityObserver;
    ${disposeParity};
  };
  const renew = () => {
    clearTimeout(lease);
    lease = setTimeout(dispose, 15000);
  };
  observer.observe(document.documentElement, {subtree:true,childList:true,attributes:true,
    attributeFilter:["aria-current","aria-pressed","data-conversation-id","data-composer-layout",
      "data-above-composer-conversation-id","data-app-action-sidebar-thread-id","data-app-shell-workspace-layout-toggle",
      "data-app-shell-active-page","data-floating-chat-surface","data-right-panel-composer-overlay-content",
      "data-includes-composer"]});
  window.addEventListener("popstate", update);
  window.addEventListener("hashchange", update);
  window.__codexParityObserver = { renew, dispose };
  renew();
  update();
})()`;

export function makeParityRenderer({ source, readStats }) {
  return async function render(client) {
    if (!client.active()) return null;
    const sequence = (client.paritySequence ?? 0) + 1;
    client.paritySequence = sequence;
    const current = () => client.active() && client.paritySequence === sequence;
    try {
      const probe = await client.call("Runtime.evaluate", {
        expression: "(" + allowedDocument + ") ? (window.__codexParityObserver?.renew(), " + identitySource + ") : null",
        returnByValue: true, silent: true,
      });
      if (!current()) return null;
      if (probe?.exceptionDetails) return { state: "broken" };
      const identity = probe?.result?.value;
      if (!identity || identity.conflicted) {
        await client.call("Runtime.evaluate", { expression: disposeParity, silent: true });
        return current() ? { state: "no-window" } : null;
      }
      const threadId = typeof identity.threadId === "string" && uuid.test(identity.threadId) ? identity.threadId : null;
      let snapshot = { status: "empty", metrics: null };
      if (threadId) {
        try { snapshot = await readStats(threadId); }
        catch { snapshot = { status: "unavailable", metrics: null }; }
      }
      if (!current()) return null;
      const view = {
        threadId,
        status: ["ready", "empty", "unavailable"].includes(snapshot?.status) ? snapshot.status : "unavailable",
        metrics: snapshot?.status === "ready" ? snapshot.metrics : null,
      };
      // A destination can switch threads after the async read but before the
      // debugger evaluates this frame. Recheck the renderer before painting.
      const expression = `
      ((view)=>{
        const here = ${identitySource};
        if (!here || here.conflicted || here.threadId !== view.threadId) return {stale:true};
        return (function(view) {\n${source}\n})(view);
      })(${JSON.stringify(view)})`;
      const result = await client.call("Runtime.evaluate", { expression, returnByValue: true, silent: true });
      if (!current() || result?.result?.value?.stale) return null;
      if (result?.exceptionDetails || !result?.result?.value?.attached) return { state: "broken" };
      return {
        state: threadId ? "healthy" : "idle",
        hud: { attached: true, inspectorOpen: result.result.value.open === true, design: "session-stats-parity" },
      };
    } catch {
      return null;
    }
  };
}
