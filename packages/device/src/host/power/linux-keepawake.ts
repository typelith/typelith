// keepAwake on Linux: an idle inhibitor through the XDG Inhibit portal (org.freedesktop.portal.Inhibit, no fd). The portal
// answers the request with one Request.Response (code 0 inhibited, 2 the backend could not) right after the call; the
// inhibition lasts until the Request is closed.
import type * as Contract from "../../power/contract.ts";
import { PlatformError } from "@lapisui/capability-types";
import { Inhibit, Request, type DBusValue } from "../../gen/linux.gen.js";
import { SESSION, busError, transport } from "../linux-dbus.js";

const PORTAL = "org.freedesktop.portal.Desktop";
const PORTAL_PATH = "/org/freedesktop/portal/desktop";
/** Inhibit flags: 8 = idle (the session must not go idle: screen blanking, locking). */
const INHIBIT_IDLE = 8;
const ANSWER_MS = 15000;

export async function keepAwake(opts?: { signal?: AbortSignal }): Promise<Contract.WakeLock> {
  const signal = opts?.signal;
  signal?.throwIfAborted();
  const token = "lith" + Math.random().toString(36).slice(2, 12);
  let match: { close(): Promise<void> } | undefined;
  let request: Request | undefined;
  let inhibited = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onSetupAbort: (() => void) | undefined;
  try {
    // the Request path is derived from this connection's unique name and the handle_token (portal spec)
    const me = transport.uniqueName(SESSION);
    request = Request.proxy(SESSION, PORTAL, `/org/freedesktop/portal/desktop/request/${me.slice(1).split(".").join("_")}/${token}`);
    const { promise: answered, resolve: answer } = Promise.withResolvers<number>();
    // subscribe before the call: the Response can arrive before the call's own reply
    match = await request.onResponse((code: number) => answer(code));
    const options = new Map<string, DBusValue>([
      ["handle_token", { kind: "string", value: token }], ["reason", { kind: "string", value: "keep awake" }],
    ]);
    await Inhibit.proxy(SESSION, PORTAL, PORTAL_PATH).inhibit("", INHIBIT_IDLE, options);
    inhibited = true;
    const wait = new Promise<number>((_, no) => {
      timer = setTimeout(() => no(new PlatformError("INTERNAL", "the Inhibit portal did not answer")), ANSWER_MS);
      if (signal !== undefined) {
        onSetupAbort = () => no(signal.reason ?? new PlatformError("USER_CANCELLED"));
        if (signal.aborted) onSetupAbort();
        else signal.addEventListener("abort", onSetupAbort, { once: true });
      }
    });
    const code = await Promise.race([answered, wait]);
    if (code === 1) throw new PlatformError("USER_CANCELLED");
    if (code !== 0) throw new PlatformError("HARDWARE_UNAVAILABLE", `the Inhibit portal backend answered ${code}`);
  } catch (error) {
    if (inhibited && request !== undefined) await request.dbusClose().catch(() => {});
    if (signal?.aborted && error === signal.reason) throw error;
    throw busError(error);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onSetupAbort !== undefined) signal?.removeEventListener("abort", onSetupAbort);
    await match?.close().catch(() => {});
  }
  const activeRequest = request!;
  const { promise: released, resolve } = Promise.withResolvers<"closed" | "revoked" | "lost">();
  let closing: Promise<void> | undefined;
  function close(): Promise<void> {
    return closing ??= (async () => {
      signal?.removeEventListener("abort", cancel);
      try {
        await activeRequest.dbusClose();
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
