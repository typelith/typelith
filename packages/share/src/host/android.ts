// Android: @lapisui/share over `jni` of `lith:ffi`: ACTION_SEND / ACTION_SEND_MULTIPLE in the system
// chooser (`Intent.createChooser`), 0 permissions. Files are streamed into `LapisFileProvider` (`cacheDir/lith-shared/<token>/`)
// and handed to the chooser with `ClipData.newUri` + `FLAG_GRANT_READ_URI_PERMISSION`; staged files outlive `share()` so slow
// receiver apps finish reading.
import { jni } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { PlatformError, eachChunk, type Source } from "@lapisui/capability-types";
import { application } from "@typelith/bindgen-android/context";
import { javaError, javaErrorName } from "@typelith/bindgen-android/errors";
import {
  ArrayList,
  ClipData,
  ClipData_Item,
  Context,
  FileOutputStream,
  Intent,
  LapisFileProvider,
  Uri,
} from "../gen/android.gen.js";
import { commonMimeType, sendExtras, shareable } from "./android-map.js";

let appContext: Context | undefined;
const app = (): Context => appContext ??= new Context(application());

let tokenSeq = 0;

interface StagedFile {
  readonly token: string;
  readonly uri: Uri;
  readonly mimeType: string;
}

export const canShare: typeof Contract.canShare = payload => shareable(payload);

async function stageInput(item: Source | File): Promise<StagedFile> {
  const token = `s-${Date.now()}-${++tokenSeq}`;
  const source = item instanceof Blob ? undefined : item;
  const name = item.name || "shared";
  const mimeType = (source !== undefined ? source.mimeType : (item as File).type) || "application/octet-stream";
  using file = LapisFileProvider.prepareStage(app(), token, name, mimeType);
  if (file === null) throw new PlatformError("INTERNAL", "failed to prepare share stage");
  try {
    {
      using out = FileOutputStream.create(file);
      let failed = false;
      try {
        await eachChunk(source !== undefined ? await source.openStream() : (item as File).stream(), chunk => out.write(chunk));
      } catch (e) {
        failed = true;
        throw e;
      } finally {
        if (failed) {
          try { out.close_(); } catch {}
        } else {
          out.close_();
        }
      }
    }
    const uri = LapisFileProvider.uriForStage(app(), token, file.getName() ?? name);
    if (uri === null) throw new PlatformError("INTERNAL", "failed to build FileProvider URI");
    return { token, uri, mimeType };
  } catch (e) {
    LapisFileProvider.revoke(app(), token);
    throw e instanceof jni.JavaException ? javaError(e) : e;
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
      for (const f of files) {
        f.uri.close();
        // Keep staged bytes on disk once handed off so receiver apps can still read after share() returns.
        if (!this.handedOff) LapisFileProvider.revoke(app(), f.token);
      }
    }
    return Promise.resolve();
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

async function stageFiles(files: readonly (Source | File)[]): Promise<StagedFile[]> {
  if (files.length > 0) LapisFileProvider.expireShared(app());
  const staged: StagedFile[] = [];
  try {
    for (const item of files) staged.push(await stageInput(item));
    return staged;
  } catch (e) {
    for (const f of staged) {
      f.uri.close();
      LapisFileProvider.revoke(app(), f.token);
    }
    throw e;
  }
}

export const prepare: typeof Contract.prepare = async payload => {
  sendExtras(payload);
  return new PreparedShare(payload, await stageFiles(payload.files ?? []));
};

function send(payload: Contract.SharePayload, staged: readonly StagedFile[]): void {
  const extras = sendExtras(payload);
  const multi = staged.length > 1;
  using intent = Intent.create(multi ? Intent.ACTION_SEND_MULTIPLE : Intent.ACTION_SEND);
  // Each fluent return owns a separate JNI reference, even when Java returns this.
  if (staged.length === 0) {
    using _t = intent.setType("text/plain");
  } else {
    using _t = intent.setType(commonMimeType(staged.map(s => s.mimeType)));
    if (multi) {
      using list = ArrayList.create();
      for (const s of staged) list.add(s.uri);
      using _s = intent.putParcelableArrayListExtra(Intent.EXTRA_STREAM, list);
    } else {
      using _s = intent.putExtraStringParcelable(Intent.EXTRA_STREAM, staged[0]!.uri);
    }
    using cr = app().getContentResolver();
    if (cr !== null) {
      using clip = ClipData.newUri(cr, extras.title ?? "shared", staged[0]!.uri);
      if (clip !== null) {
        for (let i = 1; i < staged.length; i++) {
          using ci = ClipData_Item.create(staged[i]!.uri);
          clip.addItem(ci);
        }
        intent.setClipData(clip);
      }
    }
    using _g = intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
  }
  if (extras.text !== undefined) { using _x = intent.putExtra(Intent.EXTRA_TEXT, extras.text); }
  if (extras.title !== undefined) {
    using _sub = intent.putExtra(Intent.EXTRA_SUBJECT, extras.title);
    using _ttl = intent.putExtra(Intent.EXTRA_TITLE, extras.title);
  }
  using chooser = Intent.createChooser(intent, extras.title ?? null);
  if (chooser === null) throw new PlatformError("INTERNAL");
  using _nt = chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
  if (staged.length > 0) { using _gr = chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION); }
  app().startActivity(chooser);
}

function mail(payload: Contract.SharePayload): void {
  const extras = sendExtras(payload);
  using uri = Uri.parse("mailto:");
  if (uri === null) throw new PlatformError("INTERNAL");
  using compose = Intent.create(Intent.ACTION_SENDTO);
  using _d = compose.setData(uri);
  if (extras.title !== undefined) { using _sub = compose.putExtra(Intent.EXTRA_SUBJECT, extras.title); }
  if (extras.text !== undefined) { using _x = compose.putExtra(Intent.EXTRA_TEXT, extras.text); }
  using _nt = compose.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
  app().startActivity(compose);
}

export const share: typeof Contract.share = async input => {
  const prepared = input instanceof PreparedShare ? input : undefined;
  const payload = prepared !== undefined ? prepared.payload : (input as Contract.SharePayload);
  if (payload === undefined) throw new PlatformError("INTERNAL", "the prepared share is closed");
  let owned: StagedFile[] = [];
  if (prepared === undefined) {
    sendExtras(payload);
    if (payload.files !== undefined) owned = await stageFiles(payload.files);
  }
  const staged = prepared?.staged ?? owned;
  let handedOff = false;
  try {
    send(payload, staged);
    handedOff = true;
    if (prepared !== undefined) prepared.handedOff = true;
    return { status: "submitted", channel: "sheet", target: null };
  } catch (error) {
    if (payload.fallback !== "email" || javaErrorName(error) !== "android.content.ActivityNotFoundException") {
      throw error instanceof jni.JavaException ? javaError(error) : error;
    }
    if (staged.length > 0) throw new PlatformError("UNSUPPORTED_OPTION", "nothing here takes the files, and the mail draft cannot carry them");
    try {
      mail(payload);
    } catch (e) {
      if (e instanceof jni.JavaException) throw new PlatformError("INTERNAL", `${e.name}: ${e.message}`);
      throw e;
    }
    return { status: "submitted", channel: "email", target: null };
  } finally {
    for (const f of owned) {
      f.uri.close();
      if (!handedOff) LapisFileProvider.revoke(app(), f.token);
    }
  }
};
