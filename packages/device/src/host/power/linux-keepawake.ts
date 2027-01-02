// keepAwake on Linux: an idle inhibitor through the XDG Inhibit portal (org.freedesktop.portal.Inhibit, no fd). The portal
// answers the request with one Request.Response (code 0 inhibited, 2 the backend could not) right after the call; the
// inhibition lasts until the Request is closed.
import type * as Contract from "../../power/contract.ts";
import { dbus } from "lith:ffi";
import { PlatformError } from "@lapisui/capability-types";
import { busError } from "@typelith/bindgen-dbus/errors";
import { sessionBus } from "@typelith/bindgen-dbus/bus";
import { Inhibit, Request } from "../../gen/linux.gen.js";

const PORTAL = "org.freedesktop.portal.Desktop";
const PORTAL_PATH = "/org/freedesktop/portal/desktop";
/** Inhibit flags: 8 = idle (the session must not go idle: screen blanking, locking). */
const INHIBIT_IDLE = 8;
const ANSWER_MS = 15000;

export async function keepAwake(opts?: { signal?: AbortSignal }): Promise<Contract.WakeLock> {
  const signal = opts?.signal;
  signal?.throwIfAborted();
  const token = "lith" + Math.random().toString(36).slice(2, 12);
  let request: Request | undefined;
  let inhibited = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onSetupAbort: (() => void) | undefined;
  try {
    const bus = await sessionBus();
    // the Request path is derived from this connection's unique name and the handle_token (portal spec)
    request = new Request(bus, PORTAL, `/org/freedesktop/portal/desktop/request/${bus.uniqueName.slice(1).split(".").join("_")}/${token}`);
    const stop = new AbortController();
    // subscribe before the call: the Response can arrive before the call's own reply
    using responses = request.onResponse({ signal: stop.signal });
    const options = new Map<string, dbus.Variant>([
      ["handle_token", dbus.variant("s", token)],
      ["reason", dbus.variant("s", "keep awake")],
    ]);
    await new Inhibit(bus, PORTAL, PORTAL_PATH).inhibit("", INHIBIT_IDLE, options);
    inhibited = true;
    let failure: unknown;
    let failed = false;
    const fail = (error: unknown) => {
      if (failed) return;
      failed = true;
      failure = error;
      stop.abort();
    };
    timer = setTimeout(() => fail(new PlatformError("INTERNAL", "the Inhibit portal did not answer")), ANSWER_MS);
    if (signal !== undefined) {
      onSetupAbort = () => fail(signal.reason ?? new PlatformError("USER_CANCELLED"));
      if (signal.aborted) onSetupAbort();
      else signal.addEventListener("abort", onSetupAbort, { once: true });
    }
    let code: number | undefined;
    for await (const [outcome] of responses) {
      code = outcome;
      break;
    }
    if (failed) throw failure;
    if (code === undefined) throw new PlatformError("INTERNAL", "the Inhibit portal closed without answering");
    if (code === 1) throw new PlatformError("USER_CANCELLED");
    if (code !== 0) throw new PlatformError("HARDWARE_UNAVAILABLE", `the Inhibit portal backend answered ${code}`);
  } catch (error) {
    if (inhibited && request !== undefined) await request.close().catch(() => {});
    if (signal?.aborted && error === signal.reason) throw error;
    throw busError(error);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onSetupAbort !== undefined) signal?.removeEventListener("abort", onSetupAbort);
  }
  const activeRequest = request!;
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
  if (signal?.aborted) {
    await close();
    signal.throwIfAborted();
  }
  signal?.addEventListener("abort", cancel, { once: true });
  return { released, close, [Symbol.asyncDispose]: close };
}
keepAwake satisfies typeof Contract.keepAwake;
