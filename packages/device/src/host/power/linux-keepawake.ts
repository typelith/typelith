// keepAwake on Linux: an idle inhibitor through the XDG Inhibit portal (org.freedesktop.portal.Inhibit, no fd). The portal
// answers the request with one Request.Response (code 0 inhibited, 2 the backend could not) right after the call; the
// inhibition lasts until the Request is closed.
import type * as Contract from "../../power/contract.ts";
import { dbus } from "lith:ffi";
import { PlatformError } from "@lapisui/capability-types";
import { busError } from "@typelith/bindgen-dbus/errors";
import { PORTAL, PORTAL_PATH, portalRequest } from "@typelith/bindgen-dbus/portal";
import { Inhibit, Request } from "../../gen/linux.gen.js";

/** Inhibit flags: 8 = idle (the session must not go idle: screen blanking, locking). */
const INHIBIT_IDLE = 8;
const ANSWER_MS = 15000;

export async function keepAwake(opts?: { signal?: AbortSignal }): Promise<Contract.WakeLock> {
  const signal = opts?.signal;
  signal?.throwIfAborted();
  let bus: dbus.Bus | undefined;
  const { code, path } = await portalRequest((b, options) => {
    bus = b;
    options.set("reason", dbus.variant("s", "keep awake"));
    return new Inhibit(b, PORTAL, PORTAL_PATH).inhibit("", INHIBIT_IDLE, options);
  }, { signal, timeoutMs: ANSWER_MS });
  if (signal?.aborted) {
    if (code === 0) await new Request(bus!, PORTAL, path).close().catch(() => {});
    signal.throwIfAborted();
  }
  if (code === 1) throw new PlatformError("USER_CANCELLED");
  if (code !== 0) throw new PlatformError("HARDWARE_UNAVAILABLE", `the Inhibit portal backend answered ${code}`);
  const activeRequest = new Request(bus!, PORTAL, path);
  const { promise: released, resolve } = Promise.withResolvers<"closed" | "revoked" | "lost">();
  let closing: Promise<void> | undefined;
  function close(): Promise<void> {
    return closing ??= (async () => {
      signal?.removeEventListener("abort", cancel);
      try {
        await activeRequest.close();
      } catch (error) {
        resolve("lost");
        throw busError(error);
      }
      resolve("closed");
    })();
  }
  function cancel() { void close().catch(() => {}); }
  signal?.addEventListener("abort", cancel, { once: true });
  return { released, close, [Symbol.asyncDispose]: close };
}
keepAwake satisfies typeof Contract.keepAwake;
