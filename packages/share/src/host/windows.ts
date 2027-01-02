// Windows (@lapisui/share): invokes the native Windows Share UI via IDataTransferManagerInterop
// (GetForWindow + ShowShareUIForWindow) on an STA worker with a deferred DataRequested handler.
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { Worker } from "lith:worker";
import type { ShareRequestData } from "./windows-share-thread.js";

const preparedPayloads = new WeakMap<Contract.PreparedShare, { data: ShareRequestData; closed: boolean }>();

type Reply = { ok: boolean; dataRequested?: boolean; error?: string };

/** The STA thread, kept for the next share: each new one would take native callback slots, of which a process has a fixed number (see
 *  FfiCallback). While it waits it does not keep the process alive. */
let thread: Worker | null = null;
let last: Promise<unknown> = Promise.resolve();

/** One share sheet at a time. */
function request(data: ShareRequestData): Promise<Reply> {
  const reply = last.then(() => ask(data));
  last = reply.catch(() => undefined);
  return reply;
}

async function ask(data: ShareRequestData): Promise<Reply> {
  const worker = thread ??= new Worker(new URL("./windows-share-thread.ts", import.meta.url));
  const done = Promise.withResolvers<Reply>();
  const onMessage = (v: unknown): void => { done.resolve(v as Reply); };
  const onError = (err: unknown): void => { thread = null; done.reject(err); };
  const onExit = (): void => {
    thread = null;
    done.reject(new PlatformError("INTERNAL", new Error("Windows share worker exited before replying")));
  };
  worker.on("message", onMessage).on("error", onError).on("exit", onExit);
  worker.ref();
  worker.postMessage(data);
  try {
    return await done.promise;
  } finally {
    worker.unref();
    worker.off("message", onMessage).off("error", onError).off("exit", onExit);
  }
}

function validatePayload(payload: Contract.SharePayload): ShareRequestData {
  if (payload.files && payload.files.length > 0) {
    throw new PlatformError("NOT_IMPLEMENTED", new Error("sharing files needs StorageFile staging"));
  }
  const hasContent = Boolean(payload.title || payload.text || payload.url);
  if (!hasContent) {
    throw new PlatformError("UNSUPPORTED_OPTION", new Error("share payload must include title, text, or url"));
  }
  if (payload.url) {
    try { new URL(payload.url); } catch {
      throw new PlatformError("UNSUPPORTED_OPTION", new Error("share payload url must be an absolute URL"));
    }
  }
  return {
    title: payload.title ?? payload.url ?? "Share",
    ...(payload.text !== undefined ? { text: payload.text } : {}),
    ...(payload.url !== undefined ? { url: payload.url } : {}),
  };
}

export function canShare(payload?: Contract.SharePayload): boolean {
  if (!payload) return true;
  try { validatePayload(payload); return true; } catch { return false; }
}
canShare satisfies typeof Contract.canShare;

export async function prepare(payload: Contract.SharePayload): Promise<Contract.PreparedShare> {
  const data = validatePayload(payload);
  const state = { data, closed: false };
  const close = async (): Promise<void> => { state.closed = true; };
  const handle: Contract.PreparedShare = {
    prepared: true,
    close,
    [Symbol.asyncDispose]: close,
  };
  preparedPayloads.set(handle, state);
  return handle;
}
prepare satisfies typeof Contract.prepare;

export async function share(payloadOrPrepared: Contract.SharePayload | Contract.PreparedShare): Promise<Contract.ShareResult | null> {
  let data: ShareRequestData;
  if ("prepared" in payloadOrPrepared && payloadOrPrepared.prepared === true) {
    const state = preparedPayloads.get(payloadOrPrepared);
    if (!state || state.closed) {
      throw new PlatformError("UNSUPPORTED_OPTION", new Error("PreparedShare is closed or unknown"));
    }
    data = state.data;
  } else {
    data = validatePayload(payloadOrPrepared as Contract.SharePayload);
  }
  const res = await request(data);
  if (!res.ok) {
    throw new PlatformError("INTERNAL", new Error(res.error ?? "DataTransferManager share failed"));
  }
  // the thread waits a limited time: an unasked request has shared nothing
  if (!res.dataRequested) throw new PlatformError("INTERNAL", new Error("Windows did not ask for the data to share"));
  // Windows desktop Share UI provides no completion or cancellation callback.
  return { status: "indeterminate", channel: "sheet", target: null };
}
share satisfies typeof Contract.share;
