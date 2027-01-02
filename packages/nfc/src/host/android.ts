// Android: @lapisui/nfc over `jni` of `lith:ffi` on NfcAdapter.enableReaderMode, Ndef, NdefFormatable and IsoDep (no handwritten Java).
// Reports available() === false and typed HARDWARE_UNAVAILABLE when NFC hardware is absent or disabled.
import { jni } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { ownBytes, PlatformError, type Bytes } from "@lapisui/capability-types";
import { activity, application } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import {
  Activity, Application, Application_ActivityLifecycleCallbacks, IsoDep, Ndef, NdefFormatable,
  NdefMessage, NfcAdapter, NfcAdapter_ReaderCallback, type Tag,
} from "../gen/android.gen.js";
import { decodeNdefRecord, encodeNdefMessage } from "./android-map.js";

const EMPTY = new Uint8Array(0);

interface ReaderSession {
  readonly activity: Activity;
  readonly adapter: NfcAdapter;
  closed: boolean;
  hasTag: boolean;
  onDestroyed: (() => void) | null;
  cb: jni.Implementation<"android.nfc.NfcAdapter$ReaderCallback"> | null;
}

let reading: ReaderSession | null = null;
let lifecycleHook: jni.Implementation<"android.app.Application$ActivityLifecycleCallbacks"> | undefined;

function toHex(bytes: Uint8Array | null): string {
  if (bytes === null) return "";
  let out = "";
  for (let i = 0; i < bytes.byteLength; i++) out += bytes[i]!.toString(16).padStart(2, "0");
  return out;
}

function ensureLifecycleWatch(): void {
  if (lifecycleHook !== undefined) return;
  try {
    using appObj = new Application(application().as("android.app.Application"));
    // ActivityLifecycleCallbacks run on Android's UI thread: timeout: 0 ensures the UI never waits on TS.
    lifecycleHook = Application_ActivityLifecycleCallbacks.implement({
      onActivityCreated(a, b) { a?.close(); b?.close(); },
      onActivityStarted(a) { a?.close(); },
      onActivityResumed(a) { a?.close(); },
      onActivityPaused(a) { a?.close(); },
      onActivityStopped(a) { a?.close(); },
      onActivitySaveInstanceState(a, b) { a?.close(); b?.close(); },
      onActivityDestroyed(a) {
        if (a === null) return;
        using _a = a;
        if (reading !== null && !reading.closed && !reading.hasTag && a.isSame(reading.activity)) {
          const cancel = reading.onDestroyed;
          reading.onDestroyed = null;
          cancel?.();
        }
      },
    }, 0);
    appObj.registerActivityLifecycleCallbacks(lifecycleHook);
  } catch {
    // Non-Application contexts (e.g., minimal test fixtures) cannot register lifecycle callbacks.
  }
}

function enabledAdapter(): NfcAdapter | null {
  try {
    const adapter = NfcAdapter.getDefaultAdapter(application());
    if (adapter === null) return null;
    if (!adapter.isEnabled()) { adapter.close(); return null; }
    return adapter;
  } catch (e) {
    throw javaError(e);
  }
}

function foregroundActivity(action: string): Activity {
  const raw = activity();
  if (raw === null) throw new PlatformError("SYSTEM_POLICY", action + " requires a foreground Activity");
  const act = new Activity(raw);
  if (act.isFinishing() || act.isDestroyed()) {
    act.close();
    throw new PlatformError("SYSTEM_POLICY", action + " requires a foreground Activity");
  }
  return act;
}

function reserveReader(adapter: NfcAdapter, act: Activity, onDestroyed: () => void): ReaderSession {
  // A delivered tag can stay open while another tap is requested. Never displace a pending tap.
  if (reading !== null && !reading.closed && !reading.hasTag) {
    adapter.close();
    act.close();
    throw new PlatformError("UNSUPPORTED_OPTION", "another NFC reader is pending");
  }
  const session: ReaderSession = { activity: act, adapter, closed: false, hasTag: false, onDestroyed, cb: null };
  reading = session;
  return session;
}

async function closeReader(session: ReaderSession): Promise<void> {
  if (session.closed) return;
  session.closed = true;
  session.onDestroyed = null;
  const isOwner = reading === session;
  if (isOwner) reading = null;
  try {
    if (isOwner) await session.adapter.disableReaderMode(session.activity);
  } catch {}
  finally {
    session.cb?.close();
    session.cb = null;
    session.adapter.close();
    session.activity.close();
  }
}

class AndroidNfcTag implements Contract.NfcTag {
  readonly serialNumber: string;
  readonly #session: ReaderSession;
  #tag: Tag | null;
  #isoDep: IsoDep | null = null;

  constructor(session: ReaderSession, tag: Tag, serialNumber: string) {
    this.#session = session;
    this.#tag = tag;
    this.serialNumber = serialNumber;
  }

  async readNdef(): Promise<readonly Contract.NdefRecord[]> {
    const tag = this.#tag;
    if (tag === null || this.#session.closed) throw new PlatformError("HARDWARE_UNAVAILABLE", "NFC tag session is closed");
    using ndef = Ndef.get(tag);
    if (ndef === null) throw new PlatformError("UNSUPPORTED_OPTION", "Tag does not support NDEF");
    try {
      if (!ndef.isConnected()) await ndef.connect();
      using msg = await ndef.getNdefMessage();
      const recs = msg?.getRecords() ?? [];
      const out: Contract.NdefRecord[] = [];
      for (const r of recs) {
        if (r === null) continue;
        using _r = r;
        out.push(decodeNdefRecord(r.getTnf(), r.getType() ?? EMPTY, r.getId() ?? EMPTY, r.getPayload() ?? EMPTY));
      }
      return out;
    } catch (e) {
      throw e instanceof PlatformError ? e : new PlatformError("INTERNAL", e);
    } finally {
      try { await ndef.close_(); } catch {}
    }
  }

  async transceive(command: Uint8Array): Promise<Bytes> {
    const tag = this.#tag;
    if (tag === null || this.#session.closed) throw new PlatformError("HARDWARE_UNAVAILABLE", "NFC tag session is closed");
    try {
      let dep = this.#isoDep;
      if (dep === null) {
        dep = IsoDep.get(tag);
        if (dep === null) throw new PlatformError("UNSUPPORTED_OPTION", "Tag does not support IsoDep");
        this.#isoDep = dep;
      }
      if (!dep.isConnected()) await dep.connect();
      const resp = await dep.transceive(command);
      return resp === null ? new Uint8Array(0) : ownBytes(resp);
    } catch (e) {
      throw e instanceof PlatformError ? e : new PlatformError("INTERNAL", e);
    }
  }

  async close(): Promise<void> {
    const dep = this.#isoDep;
    this.#isoDep = null;
    if (dep !== null) {
      try { await dep.close_(); } catch {}
      finally { dep.close(); }
    }
    const tag = this.#tag;
    this.#tag = null;
    tag?.close();
    await closeReader(this.#session);
  }

  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export const available: typeof Contract.available = async () => {
  using adapter = enabledAdapter();
  return adapter !== null;
};

export const open: typeof Contract.open = async options => {
  if (options.signal?.aborted) throw new PlatformError("USER_CANCELLED", "NFC session aborted");
  const adapter = enabledAdapter();
  if (adapter === null) throw new PlatformError("HARDWARE_UNAVAILABLE", "NFC adapter is unavailable or disabled");
  let act: Activity;
  try { act = foregroundActivity("NFC reader mode"); }
  catch (e) { adapter.close(); throw e; }

  ensureLifecycleWatch();
  const done = Promise.withResolvers<Contract.NfcTag>();
  let settled = false;
  const session = reserveReader(adapter, act, () => fail(new PlatformError("USER_CANCELLED", "NFC Activity destroyed")));
  const fail = (err: PlatformError): void => {
    if (settled) return;
    settled = true;
    options.signal?.removeEventListener("abort", onAbort);
    void closeReader(session);
    done.reject(err);
  };
  const onAbort = (): void => fail(new PlatformError("USER_CANCELLED", "NFC session aborted"));
  options.signal?.addEventListener("abort", onAbort, { once: true });

  let flags = NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B | NfcAdapter.FLAG_READER_NFC_F | NfcAdapter.FLAG_READER_NFC_V;
  if (options.technology === "iso7816") flags |= NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK;

  session.cb = NfcAdapter_ReaderCallback.implement({
    onTagDiscovered(tag) {
      if (settled || session.closed || tag === null) {
        tag?.close();
        return;
      }
      settled = true;
      session.hasTag = true;
      session.onDestroyed = null;
      options.signal?.removeEventListener("abort", onAbort);
      session.cb?.unref();
      done.resolve(new AndroidNfcTag(session, tag, toHex(tag.getId())));
    },
  }, 0).ref();

  try {
    await adapter.enableReaderMode(act, session.cb, flags, null);
  } catch (e) {
    fail(new PlatformError("HARDWARE_UNAVAILABLE", e));
  }
  return await done.promise;
};

export const write: typeof Contract.write = async (records, opts) => {
  const signal = opts?.signal;
  if (signal?.aborted) throw new PlatformError("USER_CANCELLED", "NFC write aborted");
  const adapter = enabledAdapter();
  if (adapter === null) throw new PlatformError("HARDWARE_UNAVAILABLE", "NFC adapter is unavailable or disabled");
  let encoded: Uint8Array;
  let act: Activity;
  try {
    encoded = encodeNdefMessage(records);
    act = foregroundActivity("NFC write");
  } catch (e) {
    adapter.close();
    throw e;
  }

  ensureLifecycleWatch();
  const done = Promise.withResolvers<void>();
  let settled = false;
  let decided = false;
  const session = reserveReader(adapter, act, () => {
    if (settled || decided) return;
    decided = true;
    void closeReader(session);
    finish(new PlatformError("USER_CANCELLED", "NFC Activity destroyed"));
  });

  const finish = (err?: unknown): void => {
    if (settled) return;
    settled = true;
    signal?.removeEventListener("abort", onAbort);
    if (err !== undefined) done.reject(err);
    else done.resolve();
  };
  const onAbort = (): void => {
    if (settled || decided) return; // the tag is being written: what comes of it is the answer
    decided = true;
    void closeReader(session);
    finish(new PlatformError("USER_CANCELLED", "NFC write aborted"));
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const flags = NfcAdapter.FLAG_READER_NFC_A | NfcAdapter.FLAG_READER_NFC_B | NfcAdapter.FLAG_READER_NFC_F | NfcAdapter.FLAG_READER_NFC_V;
  session.cb = NfcAdapter_ReaderCallback.implement({
    onTagDiscovered(tag) {
      if (settled || session.closed || tag === null) {
        tag?.close();
        return;
      }
      session.hasTag = true;
      session.onDestroyed = null;
      void (async () => {
        using _tag = tag;
        try {
          using msg = NdefMessage.create(encoded);
          using ndef = Ndef.get(tag);
          // a blank tag has no NDEF yet: formatting it writes the message
          using blank = ndef === null ? NdefFormatable.get(tag) : null;
          if (ndef === null && blank === null) {
            finish(new PlatformError("UNSUPPORTED_OPTION", "Tag does not support NDEF"));
            return;
          }
          try {
            if (ndef !== null) await ndef.connect();
            else await blank!.connect();
            if (decided) return; // called off while connecting: the caller knows
            decided = true;
            if (ndef !== null) await ndef.writeNdefMessage(msg);
            else await blank!.format(msg);
            finish();
          } finally {
            try {
              if (ndef !== null) await ndef.close_();
              else await blank!.close_();
            } catch {}
          }
        } catch (e) {
          finish(e instanceof PlatformError ? e : new PlatformError("INTERNAL", e));
        } finally {
          await closeReader(session);
        }
      })();
    },
  }, 0).ref();

  try {
    await adapter.enableReaderMode(act, session.cb, flags, null);
  } catch (e) {
    decided = true;
    void closeReader(session);
    finish(new PlatformError("HARDWARE_UNAVAILABLE", e));
  }
  return await done.promise;
};
