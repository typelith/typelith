// XDG desktop portal request/response plumbing of @lapisui/app (org.freedesktop.portal.Request). A portal method returns
// a Request object; its one Response signal (code 0 done, 1 the user cancelled, 2 failed) carries the results. The Request
// path is derived from this connection's unique name and the handle_token, so the match is added before the call: a
// Response that arrives before the call's own reply is not lost.
import { PlatformError } from "@typelith/bindgen-runtime/transport";
import type { DBusValue } from "./codec.js";
import { SESSION, busError } from "./errors.js";

interface PortalRequest {
  onResponse(handler: (code: number, results: ReadonlyMap<string, DBusValue>) => void): Promise<{ close(): Promise<void> }>;
  dbusClose(): Promise<void>;
  close?(): Promise<void>;
}

export const PORTAL = "org.freedesktop.portal.Desktop";
export const PORTAL_PATH = "/org/freedesktop/portal/desktop";

export interface PortalResponse {
  readonly code: number;
  readonly results: ReadonlyMap<string, DBusValue>;
}

type Options = { signal?: AbortSignal | undefined; timeoutMs?: number; options?: Iterable<readonly [string, DBusValue]> };
type Call = (options: Map<string, DBusValue>) => Promise<unknown>;

export function createPortalRequest(transport: { uniqueName(bus: typeof SESSION): string },
  proxy: (bus: typeof SESSION, name: string, path: string) => PortalRequest, mapError = busError,
) {
  return async (call: Call, opts: Options = {}): Promise<PortalResponse> => {
    const { signal, timeoutMs } = opts;
    if (signal?.aborted) return { code: 1, results: new Map() };
    const token = "lith" + Math.random().toString(36).slice(2, 12);
    const { promise: answered, resolve } = Promise.withResolvers<PortalResponse>();
    const respond = (code: number, results: ReadonlyMap<string, DBusValue>) => resolve({ code, results });
    const matches: { close(): Promise<void> }[] = [];
    const requests: PortalRequest[] = [];
    let request: PortalRequest | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closing: Promise<void> | undefined;
    const cancel = () => {
      closing = request?.dbusClose().catch(() => {});
      respond(1, new Map());
    };
    try {
      const sender = transport.uniqueName(SESSION).slice(1).replaceAll(".", "_");
      const path = PORTAL_PATH + "/request/" + sender + "/" + token;
      request = proxy(SESSION, PORTAL, path);
      requests.push(request);
      matches.push(await request.onResponse(respond));
      if (signal?.aborted) return { code: 1, results: new Map() };
      const options = new Map<string, DBusValue>(opts.options);
      options.set("handle_token", { kind: "string", value: token });
      const handle = await call(options);
      // Older portals can ignore handle_token. Keep both subscriptions until the first response.
      if (typeof handle === "string" && handle !== path) {
        request = proxy(SESSION, PORTAL, handle);
        requests.push(request);
        if (!signal?.aborted) matches.push(await request.onResponse(respond));
      }
      // Close only the returned handle, even if the window closed during the call.
      if (signal?.aborted) cancel();
      else signal?.addEventListener("abort", cancel, { once: true });
      if (timeoutMs === undefined) return await answered;
      const timeout = new Promise<PortalResponse>((_, reject) => {
        timer = setTimeout(() => {
          // the dialog is still up: nobody would take what the user picks in it
          closing = request?.dbusClose().catch(() => {});
          reject(new PlatformError("INTERNAL", "the portal did not answer"));
        }, timeoutMs);
      });
      return await Promise.race([answered, timeout]);
    } catch (error) {
      if (signal?.aborted) return { code: 1, results: new Map() };
      throw mapError(error);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      if (closing) {
        // The transports send Close with NO_REPLY_EXPECTED. Keep the match until the write completes.
        const limit = new Promise<void>(done => { timer = setTimeout(() => done(), 1000); });
        await Promise.race([closing, limit]);
        clearTimeout(timer);
      }
      for (const match of matches) await match.close().catch(() => {});
      for (const req of requests) await req.close?.().catch(() => {});
    }
  };
}

/** A Response code as an error: 0 is not one. */
export function responseError(code: number): PlatformError | undefined {
  if (code === 0) return undefined;
  return code === 1 ? new PlatformError("USER_CANCELLED") : new PlatformError("INTERNAL", `the portal answered ${code}`);
}
