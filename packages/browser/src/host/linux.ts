// Linux: the XDG desktop portal on the session bus. open has no in-app browser here: with
// fallback "external" the URL goes to the user's default browser through org.freedesktop.portal.OpenURI. signIn
// is the loopback flow: a lith:http server on 127.0.0.1 receives the redirect, the authorization URL is opened through
// the portal, and the callback is accepted only with exactly one matching `state`. A fixed redirect (custom scheme or
// app link) needs a registered URL handler plus a second-instance hand-over and is UNSUPPORTED_OPTION.
import type * as Contract from "../contract.d.ts";
import { dbus } from "lith:ffi";
import { serve } from "lith:http";
import { windowClosing } from "@lapisui/core/window-runtime";
import { PlatformError } from "@lapisui/capability-types";
import { busError } from "@typelith/bindgen-dbus/errors";
import { PORTAL, PORTAL_PATH, portalRequest, responseError } from "@typelith/bindgen-dbus/portal";
import { OpenURI } from "../gen/linux.gen.js";

const ANSWER_MS = 20000;

function sessionSignal(caller?: AbortSignal): AbortSignal | undefined {
  const closing = windowClosing();
  if (!closing) return caller;
  return caller ? AbortSignal.any([closing, caller]) : closing;
}

async function openExternal(url: URL, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new PlatformError("USER_CANCELLED");
  const { code } = await portalRequest((bus, options) => {
    options.set("ask", dbus.variant("b", false));
    return new OpenURI(bus, PORTAL, PORTAL_PATH).openURI("", url.href, options);
  }, signal === undefined ? { timeoutMs: ANSWER_MS } : { signal, timeoutMs: ANSWER_MS });
  const failure = responseError(code);
  if (failure) throw failure;
}

function webUrl(url: string, protocols: readonly string[]): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new PlatformError("UNSUPPORTED_OPTION");
  }
  if (!protocols.includes(parsed.protocol)) throw new PlatformError("UNSUPPORTED_OPTION");
  return parsed;
}

export async function open(url: string, opts?: Contract.BrowserOptions): Promise<"in-app" | "external"> {
  if (opts?.fallback !== "external") throw new PlatformError("UNSUPPORTED_OS", "no in-app browser on Linux");
  await openExternal(webUrl(url, ["https:", "http:"]), sessionSignal());
  return "external";
}
open satisfies typeof Contract.open;

const DONE_PAGE = "<!doctype html><meta charset=\"utf-8\"><title>Signed in</title><p>You can close this window and return to the application.</p>";

export async function signIn(opts: Contract.AuthSessionOptions): Promise<string | null> {
  const signal = sessionSignal(opts.signal);
  if (signal?.aborted) return null;
  if (opts.ephemeral === "require" || opts.redirect.kind !== "loopback" || !opts.state || !opts.redirect.path.startsWith("/")) {
    throw new PlatformError("UNSUPPORTED_OPTION");
  }
  const path = opts.redirect.path;
  const { promise: callback, resolve, reject } = Promise.withResolvers<string | null>();
  const server = await serve({ host: "127.0.0.1", port: 0 }, request => {
    const url = new URL(request.url);
    if (url.pathname !== path) return new Response("not found", { status: 404 });
    const states = url.searchParams.getAll("state");
    if (states.length !== 1 || states[0] !== opts.state) {
      reject(new PlatformError("SYSTEM_POLICY"));
      return new Response("state mismatch", { status: 400 });
    }
    resolve(url.href);
    return new Response(DONE_PAGE, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  });
  const abort = () => resolve(null);
  signal?.addEventListener("abort", abort, { once: true });
  try {
    if (signal?.aborted) return null; // while the server started
    const redirect = `http://127.0.0.1:${server.port}${path}`;
    const authorization = new URL(String(opts.authorizationUrl(redirect)));
    if (authorization.protocol !== "https:") throw new PlatformError("UNSUPPORTED_OPTION");
    await openExternal(authorization, signal);
    return await callback;
  } catch (error) {
    if (error instanceof PlatformError && error.code === "USER_CANCELLED") return null;
    throw error instanceof PlatformError ? error : busError(error);
  } finally {
    signal?.removeEventListener("abort", abort);
    await server.close({ force: true });
  }
}
signIn satisfies typeof Contract.signIn;
