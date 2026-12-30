import type * as Contract from "../contract.d.ts";
import { PlatformError, unsupported, webError } from "@lapisui/capability-types";

function httpUrl(input: string, originOnly = false): URL {
  let url: URL;
  try { url = new URL(input); } catch (cause) { throw new PlatformError("SYSTEM_POLICY", cause); }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password ||
      (originOnly && (url.pathname !== "/" || url.search || url.hash))) throw new PlatformError("SYSTEM_POLICY");
  return url;
}

export const createWebView: typeof Contract.createWebView = async options => {
  const doc = globalThis.document ?? unsupported();
  const url = httpUrl(options.url);
  const frame = doc.createElement("iframe");
  const origins = new Set(options.allowedOrigins?.map(origin => httpUrl(origin, true).origin));
  const receive = options.onMessage;
  const surfaceId = options.surfaceId;
  const webViewId = origins.size ? crypto.randomUUID() : "";
  let generation = 0;
  let closed = false;
  const ports = new Set<MessagePort>();
  function retire() {
    generation++;
    for (const port of ports) {
      port.onmessage = null;
      port.close();
    }
    ports.clear();
  }
  function loaded() {
    retire();
    const target = frame.contentWindow;
    if (closed || !target || !receive) return;
    // Exact targetOrigin restricts delivery even after cross-origin redirects.
    for (const canonicalOrigin of origins) {
      const binding: Contract.WebViewBinding = Object.freeze({
        surfaceId, webViewId, navigationGeneration: generation, mainFrameOnly: true, canonicalOrigin,
      });
      const { port1, port2 } = new MessageChannel();
      ports.add(port1);
      function active() {
        return !closed && frame.contentWindow === target && generation === binding.navigationGeneration && ports.has(port1);
      }
      port1.onmessage = ({ data: payload }) => {
        const b = payload?.binding;
        if (!active() || b?.surfaceId !== surfaceId || b.webViewId !== webViewId ||
            b.navigationGeneration !== generation || b.mainFrameOnly !== true ||
            b.canonicalOrigin !== canonicalOrigin || !(payload.data instanceof Uint8Array)) return;
        receive({
          ...binding, data: payload.data,
          async reply(data) {
            if (!active()) throw new PlatformError("SYSTEM_POLICY");
            try { port1.postMessage({ binding, data }); } catch (e) { throw webError(e); }
          },
        });
      };
      target.postMessage({ type: "lapis", binding }, canonicalOrigin, [port2]);
    }
  }
  if (options.sandbox !== undefined) frame.setAttribute("sandbox", options.sandbox);
  if (origins.size) frame.addEventListener("load", loaded);
  frame.src = url.href;
  async function close() {
    if (closed) return;
    closed = true;
    frame.removeEventListener("load", loaded);
    retire();
    frame.remove();
  }
  return {
    view: { slot: "web", element: frame }, close, [Symbol.asyncDispose]: close,
    async navigate(input) {
      if (closed) throw new PlatformError("HARDWARE_UNAVAILABLE");
      const next = httpUrl(input);
      retire();
      // a fragment navigation keeps the document and fires no load: it gets its new port here
      const fragment = next.hash !== "" && next.href.split("#")[0] === frame.src.split("#")[0];
      frame.src = next.href;
      if (fragment && origins.size) loaded();
    },
  };
};
