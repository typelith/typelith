// XDG Email portal. Stage streams in private per-attachment directories and send attachment_fds (ah).
import { fds } from "@typelith/bindgen-dbus";
import { currentLifecycle } from "@lapisui/core/window-runtime";
import { Attachments, validFiles } from "./linux-attachments.js";
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { Email } from "../gen/linux.gen.js";
import { SESSION } from "./linux-dbus.js";
import { PORTAL, PORTAL_PATH, portalRequest, responseError } from "./linux-portal.js";
import { bodyOf, hasContent } from "./linux-map.js";

const ANSWER_MS = 120000; // the user may take a while in the mail client's compose step

/** A Linux desktop has no share sheet, only the draft of a mail, which the caller must ask for. */
const byEmail = (payload?: Contract.SharePayload): boolean => payload?.fallback === "email";

export function canShare(payload?: Contract.SharePayload): boolean {
  return payload !== undefined && byEmail(payload) && validFiles(payload) && (hasContent(payload) || !!payload.files?.length);
}
canShare satisfies typeof Contract.canShare;

class Prepared implements Contract.PreparedShare {
  readonly attachments = new Attachments();
  readonly prepared = true;
  payload: Contract.SharePayload | null;
  constructor(payload: Contract.SharePayload) { this.payload = payload; }
  async close(): Promise<void> { this.payload = null; await this.attachments.close(); }
  [Symbol.asyncDispose]() { return this.close(); }
}

function check(payload: Contract.SharePayload): void {
  if (!byEmail(payload)) throw new PlatformError("UNSUPPORTED_OPTION", 'Linux has no share sheet: pass fallback: "email" to share by mail');
  if (!canShare(payload)) throw new PlatformError("UNSUPPORTED_OPTION");
}

export async function prepare(payload: Contract.SharePayload): Promise<Contract.PreparedShare> {
  check(payload);
  const prepared = new Prepared({ ...payload });
  try {
    await prepared.attachments.stage(payload);
    return prepared;
  } catch (error) {
    await prepared.close();
    throw error instanceof PlatformError ? error : new PlatformError("INTERNAL", error);
  }
}
prepare satisfies typeof Contract.prepare;

export async function share(input: Contract.SharePayload | Contract.PreparedShare): Promise<Contract.ShareResult> {
  const window = currentLifecycle();
  const signal = window?.mounted ? window.closing : undefined;
  if (!("prepared" in input)) {
    const prepared = await prepare(input);
    try { return await send(prepared, signal); } finally { await prepared.close(); }
  }
  return send(input, signal);
}

async function send(input: Contract.PreparedShare, signal?: AbortSignal): Promise<Contract.ShareResult> {
  if (!(input instanceof Prepared) || input.payload === null) throw new PlatformError("UNSUPPORTED_OPTION");
  const payload = input.payload;
  const handles: number[] = [];
  try {
    for (const path of input.attachments.paths) handles.push(fds.open(path, false, true));
    const { code } = await portalRequest(async options => {
      if (handles.length) options.set("attachment_fds", { kind: "array", signature: "h", items: handles.map(value => ({ kind: "fd", value })) });
      if (payload.title !== undefined) options.set("subject", { kind: "string", value: payload.title.toWellFormed() });
      options.set("body", { kind: "string", value: bodyOf(payload) });
      return Email.proxy(SESSION, PORTAL, PORTAL_PATH).composeEmail("", options);
    }, { timeoutMs: ANSWER_MS, signal });
    if (code === 1) return { status: "cancelled", channel: "email", target: null };
    const failure = responseError(code);
    if (failure) throw failure;
    input.attachments.submitted();
    return { status: "submitted", channel: "email", target: null };
  } catch (error) {
    throw error instanceof PlatformError ? error : new PlatformError("INTERNAL", error);
  } finally {
    for (const handle of handles) fds.close(handle);
  }
}
share satisfies typeof Contract.share;
