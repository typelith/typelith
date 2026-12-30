// The desktop OAuth / OIDC loopback redirect (RFC 8252 §7.3): listen on 127.0.0.1:0 first, build the
// authorization URL from the real redirect URI, open it in the system browser, and finish on the first request to the
// redirect path that carries the expected `state`. Shared by the Windows and Linux hosts (only `open` differs).
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { serve } from "lith:http";

const DONE = "<!doctype html><meta charset=utf-8><title>Signed in</title><p>You can close this window.</p>";

/** `open(url)` shows the URL in the system browser and reports whether a handler took it. */
export async function loopbackAuthSession(
  opts: Contract.AuthSessionOptions, open: (url: string) => boolean,
): Promise<Contract.AuthSessionResult> {
  if (opts.signal?.aborted) return { status: "cancelled" };
  if (opts.ephemeral === "require") throw new PlatformError("UNSUPPORTED_OPTION", new Error("the system browser cannot promise an ephemeral session"));
  if (opts.redirect.kind !== "loopback" || opts.state === "") {
    throw new PlatformError("UNSUPPORTED_OPTION", new Error("desktop auth sessions use a loopback redirect and a state"));
  }
  const path = opts.redirect.path.startsWith("/") ? opts.redirect.path : "/" + opts.redirect.path;
  const result = Promise.withResolvers<Contract.AuthSessionResult>();
  const server = await serve({ host: "127.0.0.1", port: 0 }, (request) => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return new Response("bad request", { status: 400 });
    }
    if (url.pathname !== path) return new Response("not found", { status: 404 });
    const states = url.searchParams.getAll("state");
    if (states.length !== 1 || states[0] !== opts.state) return new Response("state mismatch", { status: 400 });
    result.resolve({ status: "success", url: url.href });
    return new Response(DONE, { headers: { "content-type": "text/html; charset=utf-8" } });
  });
  const cancel = (): void => { result.resolve({ status: "cancelled" }); };
  opts.signal?.addEventListener("abort", cancel, { once: true });
  try {
    if (opts.signal?.aborted) return { status: "cancelled" }; // while the server started
    const redirectUri = "http://127.0.0.1:" + String(server.port) + path;
    let authorization: URL;
    try {
      authorization = new URL(String(opts.authorizationUrl(redirectUri)));
    } catch (e) {
      throw new PlatformError("UNSUPPORTED_OPTION", e instanceof Error ? e : new Error(String(e)));
    }
    if (authorization.protocol !== "https:") throw new PlatformError("UNSUPPORTED_OPTION", new Error("the authorization URL must be https"));
    if (!open(authorization.href)) throw new PlatformError("HARDWARE_UNAVAILABLE", new Error("no browser handles https URLs"));
    return await result.promise;
  } finally {
    opts.signal?.removeEventListener("abort", cancel);
    await server.close({ force: true });
  }
}
