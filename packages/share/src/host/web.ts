import type * as Contract from "../contract.d.ts";
import { PlatformError, unsupported, webError } from "@lapisui/capability-types";
import { bodyOf, hasContent } from "./linux-map.js";

function dataFor(payload: Contract.SharePayload, files: File[]): ShareData {
  const data: ShareData = {};
  if (payload.title !== undefined) data.title = payload.title;
  if (payload.text !== undefined) data.text = payload.text;
  if (payload.url !== undefined) data.url = payload.url;
  if (files.length) data.files = files;
  return data;
}

function direct(payload: Contract.SharePayload): ShareData {
  const files: File[] = [];
  for (const input of payload.files ?? []) {
    // Opening a stream here loses transient user activation. Use prepare first.
    if (!(input instanceof File)) throw new PlatformError("UNSUPPORTED_OPTION");
    files.push(input);
  }
  return dataFor(payload, files);
}

/** The draft of a mail: what a browser without a share sheet has, when the caller asks for it. */
function draft(payload: Contract.SharePayload): string | null {
  if (typeof globalThis.navigator?.share === "function" || payload.fallback !== "email" || payload.files?.length || !hasContent(payload)) return null;
  return "mailto:?subject=" + encodeURIComponent(payload.title ?? "") + "&body=" + encodeURIComponent(bodyOf(payload));
}

export function canShare(payload?: Contract.SharePayload): boolean {
  if (!globalThis.navigator?.share) return !!payload && draft(payload) !== null;
  if (!payload) return true;
  try {
    const data = direct(payload);
    return navigator.canShare ? navigator.canShare(data) : !data.files && Object.keys(data).length > 0;
  } catch { return false; }
}

class Prepared implements Contract.PreparedShare {
  readonly prepared = true;
  /** A string is a mailto: URL. */
  data: ShareData | string | null;
  cleanup: (() => Promise<void>) | undefined;
  closing?: Promise<void>;

  constructor(data: ShareData | string, cleanup?: () => Promise<void>) {
    this.data = data;
    this.cleanup = cleanup;
  }

  close(): Promise<void> {
    this.data = null;
    return this.closing ??= this.cleanup?.() ?? Promise.resolve();
  }

  [Symbol.asyncDispose]() { return this.close(); }
}

export async function prepare(payload: Contract.SharePayload): Promise<Contract.PreparedShare> {
  const mail = draft(payload);
  if (mail !== null) return new Prepared(mail);
  if (!canShare()) unsupported();
  const files: File[] = [];
  let dir: FileSystemDirectoryHandle | undefined;
  let cleanup: (() => Promise<void>) | undefined;
  try {
    for (const input of payload.files ?? []) {
      if (input instanceof File) {
        files.push(input);
        continue;
      }
      if (!dir) {
        if (!navigator.storage?.getDirectory) unsupported();
        const root = await navigator.storage.getDirectory();
        const id = "lapis-share-" + crypto.randomUUID();
        dir = await root.getDirectoryHandle(id, { create: true });
        cleanup = () => root.removeEntry(id, { recursive: true });
      }
      const handle = await dir.getFileHandle(String(files.length), { create: true });
      const stream = await input.openStream();
      await stream.pipeTo(await handle.createWritable());
      files.push(new File([await handle.getFile()], input.name, { type: input.mimeType }));
    }
    return new Prepared(dataFor(payload, files), cleanup);
  } catch (error) {
    await cleanup?.();
    throw webError(error);
  }
}

export async function share(input: Contract.SharePayload | Contract.PreparedShare): Promise<Contract.ShareResult> {
  const mail = "prepared" in input ? null : draft(input);
  if (mail === null && !("prepared" in input) && !canShare()) unsupported();
  const data = mail ?? ("prepared" in input ? input instanceof Prepared && input.data : direct(input));
  if (!data) throw new PlatformError("UNSUPPORTED_OPTION");
  if (typeof data === "string") {
    location.assign(data);
    return { status: "indeterminate", channel: "email", target: null };
  }
  try {
    await navigator.share(data);
    return { status: "submitted", channel: "web", target: null };
  } catch (error) {
    const failure = webError(error);
    if (failure.code !== "USER_CANCELLED") throw failure;
    return { status: "cancelled", channel: "web", target: null };
  }
}

canShare satisfies typeof Contract.canShare;
prepare satisfies typeof Contract.prepare;
share satisfies typeof Contract.share;
