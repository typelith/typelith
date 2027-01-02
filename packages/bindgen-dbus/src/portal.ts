// XDG desktop portal request/response plumbing over `dbus` of `lith:ffi` (org.freedesktop.portal.Request).
// A portal method returns a Request object; its one Response signal (code 0 done, 1 the user cancelled, 2 failed)
// carries the results. The Request path is derived from this connection's unique name and the handle_token, so
// the signal is subscribed before the call: a Response that arrives before the call's own reply is not lost.
import { dbus } from "lith:ffi";
import { PlatformError } from "@typelith/bindgen-runtime/transport";
import { sessionBus } from "./bus.js";
import { busError } from "./errors.js";

export const PORTAL = "org.freedesktop.portal.Desktop";
export const PORTAL_PATH = "/org/freedesktop/portal/desktop";
const REQUEST = "org.freedesktop.portal.Request";

export interface PortalResponse {
  readonly code: number;
  readonly results: Map<string, dbus.Variant>;
  /** The Request object path that emitted this Response; empty when cancelled before one arrived. */
  readonly path: string;
}

const cancelled = (): PortalResponse => ({ code: 1, results: new Map(), path: "" });

export interface PortalOptions {
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number;
  readonly options?: Iterable<readonly [string, dbus.Variant]>;
  readonly mapError?: (error: unknown) => PlatformError;
}

export async function portalRequest(
  call: (bus: dbus.Bus, options: Map<string, dbus.Variant>) => Promise<unknown>,
  opts: PortalOptions = {},
): Promise<PortalResponse> {
  const { signal, timeoutMs, mapError = busError } = opts;
  if (signal?.aborted) return cancelled();
  const token = "lith" + Math.random().toString(36).slice(2, 12);
  const { promise: answered, resolve, reject } = Promise.withResolvers<PortalResponse>();
  answered.catch(() => {}); // avoid an unhandled rejection if `call` throws before `answered` is awaited
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closing: Promise<void> | undefined;
  let closeRequest: (() => Promise<void>) | undefined;
  let done = false;
  let listening = false;
  const finish = (response: PortalResponse) => {
    if (done) return;
    done = true;
    resolve(response);
  };
  const cancel = () => {
    if (done) return;
    closing = closeRequest?.().catch(() => {});
    finish(cancelled());
  };
  try {
    const bus = await sessionBus();
    if (signal?.aborted) return cancelled();
    const closeAt = (at: string) => () => bus.object(PORTAL, at).interface(REQUEST).method("Close", { arguments: [], return: "", noReply: true })();
    const subscribe = (at: string) => {
      const responses = bus.object(PORTAL, at).interface(REQUEST).signal("Response", "ua{sv}", { signal: stop.signal });
      void (async () => {
        try {
          for await (const [code, results] of responses) {
            finish({ code, results, path: at });
            return;
          }
        } catch (error) {
          reject(error);
        }
      })();
      return closeAt(at);
    };
    const sender = bus.uniqueName.slice(1).replaceAll(".", "_");
    const path = PORTAL_PATH + "/request/" + sender + "/" + token;
    closeRequest = subscribe(path);
    if (signal?.aborted) return cancelled();
    const options = new Map<string, dbus.Variant>(opts.options);
    options.set("handle_token", dbus.variant("s", token));
    const handle = await call(bus, options);
    // Older portals can ignore handle_token. Keep both subscriptions until the first response.
    if (typeof handle === "string" && handle !== path) {
      closeRequest = signal?.aborted ? closeAt(handle) : subscribe(handle);
    }
    // Close only the returned handle, even if the window closed during the call.
    if (signal?.aborted) cancel();
    else if (signal !== undefined) { signal.addEventListener("abort", cancel, { once: true }); listening = true; }
    if (timeoutMs === undefined) return await answered;
    const timeout = new Promise<PortalResponse>((_, fail) => {
      timer = setTimeout(() => {
        // the dialog is still up: nobody would take what the user picks in it
        closing = closeRequest?.().catch(() => {});
        fail(new PlatformError("INTERNAL", "the portal did not answer"));
      }, timeoutMs);
    });
    return await Promise.race([answered, timeout]);
  } catch (error) {
    if (signal?.aborted) return cancelled();
    throw mapError(error);
  } finally {
    clearTimeout(timer);
    if (listening) signal?.removeEventListener("abort", cancel);
    if (closing) {
      // Wait for Close to finish (bounded to 1 s) before dropping the signal subscription.
      let closeTimer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([closing, new Promise<void>(done => { closeTimer = setTimeout(() => done(), 1000); })]);
      clearTimeout(closeTimer);
    }
    stop.abort();
  }
}

/** A Response code as an error: 0 is not one. */
export function responseError(code: number): PlatformError | undefined {
  if (code === 0) return undefined;
  return code === 1 ? new PlatformError("USER_CANCELLED") : new PlatformError("INTERNAL", `the portal answered ${code}`);
}
