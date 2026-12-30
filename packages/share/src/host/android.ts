// Android: @lapisui/share over the real JNI bridge (@typelith/bindgen-android): ACTION_SEND / ACTION_SEND_MULTIPLE in the system
// chooser (`Intent.createChooser`), 0 permissions. Files are streamed into `LapisFileProvider` (`cacheDir/lith-shared/<token>/`)
// and handed to the chooser with `ClipData.newUri` + `FLAG_GRANT_READ_URI_PERMISSION`; staged files outlive `share()` so slow
// receiver apps finish reading.
import type * as Contract from "../contract.d.ts";
import { PlatformError, closeOwned, type Source } from "@lapisui/capability-types";
import { ClipData, ClipData_Item, FileOutputStream, Intent, LapisFileProvider, Uri, type Context } from "../gen/android.gen.js";
import { applicationContext } from "./android-bridge.js";
import { commonMimeType, sendExtras, shareable } from "./android-map.js";

const ACTION_SEND = "android.intent.action.SEND";
const ACTION_SEND_MULTIPLE = "android.intent.action.SEND_MULTIPLE";
const ACTION_SENDTO = "android.intent.action.SENDTO";
const EXTRA_TEXT = "android.intent.extra.TEXT";
const EXTRA_SUBJECT = "android.intent.extra.SUBJECT";
const EXTRA_TITLE = "android.intent.extra.TITLE";
const EXTRA_STREAM = "android.intent.extra.STREAM";
const FLAG_GRANT_READ_URI_PERMISSION = 0x00000001;
const FLAG_ACTIVITY_NEW_TASK = 0x10000000;

let tokenSeq = 0;

interface StagedFile {
  readonly token: string;
  readonly uri: Uri;
  readonly mimeType: string;
}

export const canShare: typeof Contract.canShare = payload => shareable(payload);

async function stageInput(app: Context, item: Source | File): Promise<StagedFile> {
  const token = `s-${Date.now()}-${++tokenSeq}`;
  const source = item instanceof Blob ? undefined : item;
  const name = item.name || "shared";
  const mimeType = (source !== undefined ? source.mimeType : (item as File).type) || "application/octet-stream";
  const file = LapisFileProvider.prepareStage(app, token, name, mimeType);
  if (file === undefined) throw new PlatformError("INTERNAL", "failed to prepare share stage");
  try {
    const out = FileOutputStream.init(file);
    let failed = false;
    try {
      const stream = source !== undefined ? await source.openStream() : (item as File).stream();
      const reader = stream.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value !== undefined && value.byteLength > 0) out.writeByteArray(value);
        }
      } catch (e) {
        // A tee branch may wait for its sibling indefinitely.
        void reader.cancel(e).catch(() => {});
        throw e;
      } finally {
        reader.releaseLock();
      }
    } catch (e) {
      failed = true;
      throw e;
    } finally {
      if (failed) {
        try { closeOwned(out); } catch {}
      } else {
        closeOwned(out);
      }
    }
    const uri = LapisFileProvider.uriForStage(app, token, file.getName() ?? name);
    if (uri === undefined) throw new PlatformError("INTERNAL", "failed to build FileProvider URI");
    return { token, uri, mimeType };
  } catch (e) {
    LapisFileProvider.revoke(app, token);
    throw e;
  } finally {
    void file.close();
  }
}

class PreparedShare implements Contract.PreparedShare {
  readonly prepared = true;
  payload: Contract.SharePayload | undefined;
  staged: StagedFile[] | undefined;
  handedOff = false;
  constructor(payload: Contract.SharePayload, staged: StagedFile[]) {
    this.payload = payload;
    this.staged = staged;
  }
  close(): Promise<void> {
    this.payload = undefined;
    const files = this.staged;
    this.staged = undefined;
    if (files !== undefined) {
      const app = applicationContext();
      for (const f of files) {
        void f.uri.close();
        // Keep staged bytes on disk once handed off so receiver apps can still read after share() returns.
        if (!this.handedOff) LapisFileProvider.revoke(app, f.token);
      }
    }
    return Promise.resolve();
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

async function stageFiles(app: Context, files: readonly (Source | File)[]): Promise<StagedFile[]> {
  if (files.length > 0) LapisFileProvider.expireShared(app);
  const staged: StagedFile[] = [];
  try {
    for (const item of files) staged.push(await stageInput(app, item));
    return staged;
  } catch (e) {
    for (const f of staged) {
      void f.uri.close();
      LapisFileProvider.revoke(app, f.token);
    }
    throw e;
  }
}

export const prepare: typeof Contract.prepare = async payload => {
  sendExtras(payload);
  return new PreparedShare(payload, await stageFiles(applicationContext(), payload.files ?? []));
};

function send(payload: Contract.SharePayload, staged: readonly StagedFile[]): void {
  const extras = sendExtras(payload);
  const app = applicationContext();
  const multi = staged.length > 1;
  const intent = Intent.initString(multi ? ACTION_SEND_MULTIPLE : ACTION_SEND);
  // Each fluent return owns a separate JNI reference, even when Java returns this.
  try {
    if (staged.length === 0) {
      void intent.setType("text/plain").close();
    } else {
      void intent.setType(commonMimeType(staged.map(s => s.mimeType))).close();
      if (multi) {
        void intent.putParcelableArrayListExtra(EXTRA_STREAM, staged.map(s => s.uri)).close();
      } else {
        void intent.putExtraStringParcelable(EXTRA_STREAM, staged[0]!.uri).close();
      }
      const cr = app.getContentResolver();
      if (cr !== undefined) {
        try {
          const clip = ClipData.newUri(cr, extras.title ?? "shared", staged[0]!.uri);
          if (clip !== undefined) {
            try {
              for (let i = 1; i < staged.length; i++) {
                const ci = ClipData_Item.initUri(staged[i]!.uri);
                try { clip.addItem(ci); } finally { void ci.close(); }
              }
              intent.setClipData(clip);
            } finally {
              void clip.close();
            }
          }
        } finally {
          void cr.close();
        }
      }
      void intent.addFlags(FLAG_GRANT_READ_URI_PERMISSION).close();
    }
    if (extras.text !== undefined) void intent.putExtraStringString(EXTRA_TEXT, extras.text).close();
    if (extras.title !== undefined) {
      void intent.putExtraStringString(EXTRA_SUBJECT, extras.title).close();
      void intent.putExtraStringString(EXTRA_TITLE, extras.title).close();
    }
    const chooser = Intent.createChooser(intent, extras.title);
    if (chooser === undefined) throw new PlatformError("INTERNAL");
    try {
      void chooser.addFlags(FLAG_ACTIVITY_NEW_TASK).close();
      if (staged.length > 0) void chooser.addFlags(FLAG_GRANT_READ_URI_PERMISSION).close();
      app.startActivity(chooser);
    } finally {
      void chooser.close();
    }
  } finally {
    void intent.close();
  }
}

function mail(payload: Contract.SharePayload): void {
  const extras = sendExtras(payload);
  const app = applicationContext();
  const uri = Uri.parse("mailto:");
  if (uri === undefined) throw new PlatformError("INTERNAL");
  const compose = Intent.initString(ACTION_SENDTO);
  try {
    void compose.setData(uri).close();
    if (extras.title !== undefined) void compose.putExtraStringString(EXTRA_SUBJECT, extras.title).close();
    if (extras.text !== undefined) void compose.putExtraStringString(EXTRA_TEXT, extras.text).close();
    void compose.addFlags(FLAG_ACTIVITY_NEW_TASK).close();
    app.startActivity(compose);
  } finally {
    void compose.close();
    void uri.close();
  }
}

export const share: typeof Contract.share = async input => {
  const prepared = input instanceof PreparedShare ? input : undefined;
  const payload = prepared !== undefined ? prepared.payload : (input as Contract.SharePayload);
  if (payload === undefined) throw new PlatformError("INTERNAL", "the prepared share is closed");
  const app = applicationContext();
  let owned: StagedFile[] = [];
  if (prepared === undefined) {
    sendExtras(payload);
    if (payload.files !== undefined) owned = await stageFiles(app, payload.files);
  }
  const staged = prepared?.staged ?? owned;
  let handedOff = false;
  try {
    send(payload, staged);
    handedOff = true;
    if (prepared !== undefined) prepared.handedOff = true;
    return { status: "submitted", channel: "sheet", target: null };
  } catch (error) {
    if (payload.fallback !== "email" || !(error instanceof Error) || !/ActivityNotFoundException/.test(error.message)) throw error;
    if (staged.length > 0) throw new PlatformError("UNSUPPORTED_OPTION", "nothing here takes the files, and the mail draft cannot carry them");
    mail(payload);
    return { status: "submitted", channel: "email", target: null };
  } finally {
    for (const f of owned) {
      void f.uri.close();
      if (!handedOff) LapisFileProvider.revoke(app, f.token);
    }
  }
};
