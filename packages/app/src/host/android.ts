// Android: @lapisui/app over `jni` of `lith:ffi` (android.jar API 29 + LapisIntents + LapisDocument).
//   info          the package name, packaging "apk"
//   dirs          getFilesDir / getCacheDir / cacheDir/tmp (created)
//   openUrl       ACTION_VIEW of http(s) / mailto / tel; false when no app handles it
//   openSettings  the app's own system settings page (ACTION_APPLICATION_DETAILS_SETTINGS); "accepted" once started
//   locale / watchLocale  java.util.Locale + TimeZone + DateFormat.is24HourFormat; BroadcastReceiver.extend (timeout: 0)
//   deepLinks     LapisIntents queue (onCreate + onNewIntent VIEW intents for non-file/content schemes), per-consumer ack; the queue is in memory, so what is not acked goes with the process
//   openItems     LapisIntents queue (SEND / SEND_MULTIPLE / VIEW content://), ContentResolver streaming Sources with Lease
//   acquireSingleInstance  Android singleTask LapisActivity + onNewIntent activation handoff (always isPrimary: true on mobile)
//   alert / confirm        framework AlertDialog.Builder directly on the UI thread (--main)
// NOT_IMPLEMENTED: in-app review (a Play service) and completion tasks (a short foreground service). Not provided by the
// platform (UNSUPPORTED_OS): badge count, reveal-in-file-manager. autostart answers "unsupported".
import { jni } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed, type Lease, type OwnedSource } from "@lapisui/capability-types";
import { aborted, latest, queued } from "@lapisui/capability-types/feed";
import { activity, application } from "@typelith/bindgen-android/context";
import { ContentUriSource, ffiDocument, type DocumentReader } from "@typelith/bindgen-android/document";
import { javaError, javaErrorName } from "@typelith/bindgen-android/errors";
import {
  Activity,
  AlertDialog_Builder,
  Context,
  DateFormat,
  DialogInterface_OnClickListener,
  DialogInterface_OnDismissListener,
  File,
  Intent,
  IntentFilter,
  LapisDocument,
  LapisDocument_Callback,
  LapisIntents,
  LapisIntents_ActivationListener,
  LapisIntents_Listener,
  Locale as JLocale,
  R_string,
  TimeZone,
  Uri,
} from "../gen/android.gen.js";
import { LOCALE_ACTIONS, SETTINGS_ACTION, measurementOf, sameLocale } from "./android-map.js";
import { checkUrl } from "./open-url.js";

async function unsupported(): Promise<never> { throw new PlatformError("UNSUPPORTED_OS"); }
export const setBadge: typeof Contract.setBadge = unsupported;
export const revealFile: typeof Contract.revealFile = unsupported;
export const autostartStatus: typeof Contract.autostartStatus = async () => "unsupported";
export const setAutostart: typeof Contract.setAutostart = async () => "unsupported";
async function unwritten(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }
export const requestReview: typeof Contract.requestReview = unwritten;
export const beginCompletion: typeof Contract.beginCompletion = unwritten;

const DISPLAY_NAME = "_display_name";
const SIZE = "_size";

let appContext: Context | undefined;
const app = (): Context => appContext ??= new Context(application());

const makeDocumentCallback = (onResult: (chunk: Uint8Array | null, code: string | null, message: string | null) => void) =>
  LapisDocument_Callback.implement({ onResult }, 0);

function openDocument(uri: Uri): DocumentReader | undefined {
  const doc = LapisDocument.at(app(), uri);
  return doc === null ? undefined : ffiDocument(doc, makeDocumentCallback);
}

export const info: typeof Contract.info = async () => {
  try {
    return { id: app().getPackageName() ?? null, packaging: "apk" };
  } catch (e) { throw javaError(e); }
};

export const dirs: typeof Contract.dirs = async () => {
  try {
    const path = (dir: File | null): string => {
      if (dir === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
      using _d = dir;
      return dir.getAbsolutePath() ?? "";
    };
    const data = path(app().getFilesDir());
    const cache = path(app().getCacheDir());
    using tmp = File.create(cache, "tmp");
    tmp.mkdirs();
    return { data, cache, temp: tmp.getAbsolutePath() ?? `${cache}/tmp` };
  } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
};

function start(action: string, uriText: string): boolean {
  using uri = Uri.parse(uriText);
  if (uri === null) throw new PlatformError("INTERNAL");
  using intent = Intent.create(action, uri);
  using _f = intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
  try {
    app().startActivity(intent);
    return true;
  } catch (error) {
    if (javaErrorName(error) === "android.content.ActivityNotFoundException") return false;
    throw error instanceof jni.JavaException ? javaError(error) : error;
  }
}

export const openUrl: typeof Contract.openUrl = async url => start(Intent.ACTION_VIEW, checkUrl(url));

export const openSettings: typeof Contract.openSettings = async () => {
  try {
    return start(SETTINGS_ACTION, `package:${app().getPackageName() ?? ""}`) ? "accepted" : "declined";
  } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
};

function currentLocale(): Contract.Locale {
  using loc = JLocale.getDefault();
  using zone = TimeZone.getDefault();
  return {
    language: loc?.toLanguageTag() ?? "und",
    timeZone: zone?.getID() ?? "UTC",
    hour24: DateFormat.is24HourFormat(app()),
    measurementSystem: measurementOf(loc?.getCountry() ?? ""),
  };
}

export const locale: typeof Contract.locale = async () => {
  try { return currentLocale(); } catch (e) { throw javaError(e); }
};

export const watchLocale: typeof Contract.watchLocale = opts => latest<Contract.Locale>(async (emit, signal) => {
  try {
    let previous = currentLocale();
    // onReceive runs on Android's UI thread: timeout: 0 ensures locale broadcasts never stall the UI thread.
    using Receiver = jni.find("android.content.BroadcastReceiver").extend({
      arguments: [],
      methods: {
        onReceive: {
          arguments: ["android.content.Context?", "android.content.Intent?"], return: "void", timeout: 0,
          call(self, context, intent) {
            using _s = self;
            using _c = context;
            using _i = intent;
            if (signal.aborted) return;
            const next = currentLocale();
            if (sameLocale(previous, next)) return;
            previous = next;
            emit(next);
          },
        },
      },
    }).ref();
    using receiver = Receiver.create();
    {
      using filter = IntentFilter.create(LOCALE_ACTIONS[0]!);
      for (const action of LOCALE_ACTIONS.slice(1)) filter.addAction(action);
      using _sticky = await app().registerReceiver(receiver, filter);
    }
    try {
      await aborted(signal);
    } finally {
      await app().unregisterReceiver(receiver);
    }
  } catch (e) { throw e instanceof jni.JavaException ? javaError(e) : e; }
}, opts?.signal);

function extractDeepLinkUrl(intent: Intent): string | undefined {
  if (intent.getAction() !== Intent.ACTION_VIEW) return undefined;
  const raw = intent.getDataString();
  if (raw === null || raw === "") return undefined;
  const lower = raw.toLowerCase();
  if (lower.startsWith("content:") || lower.startsWith("file:")) return undefined;
  return raw;
}

class OpenSelection implements Contract.OpenItemSelection {
  readonly files: readonly (OwnedSource & Lease)[];
  constructor(files: readonly (OwnedSource & Lease)[]) { this.files = files; }
  async close(): Promise<void> { await Promise.all(this.files.map(f => f.close())); }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

function buildItemSource(uri: Uri, fallbackMime: string | null): OwnedSource & Lease {
  let name = uri.getLastPathSegment() ?? "item";
  let size: number | null = null;
  let mimeType = fallbackMime ?? "application/octet-stream";
  using cr = app().getContentResolver();
  if (cr !== null) {
    const resolvedMime = cr.getType(uri);
    if (resolvedMime !== null && resolvedMime !== "") mimeType = resolvedMime;
    using cursor = cr.query(uri, [DISPLAY_NAME, SIZE], null, null, null);
    if (cursor !== null) {
      try {
        if (cursor.moveToFirst()) {
          const nameIdx = cursor.getColumnIndex(DISPLAY_NAME);
          if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
            const dn = cursor.getString(nameIdx);
            if (dn !== null && dn !== "") name = dn;
          }
          const sizeIdx = cursor.getColumnIndex(SIZE);
          if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) size = Number(cursor.getLong(sizeIdx));
        }
      } finally {
        cursor.close_();
      }
    }
  }
  return new ContentUriSource<Uri>(openDocument, uri, name, mimeType, size, "item lease is closed");
}

function extractOpenItems(intent: Intent): Pick<Contract.OpenItems, "selection" | "text"> | undefined {
  const action = intent.getAction();
  if (action !== Intent.ACTION_SEND && action !== Intent.ACTION_SEND_MULTIPLE && action !== Intent.ACTION_VIEW) return undefined;
  if (action === Intent.ACTION_VIEW) {
    const raw = intent.getDataString()?.toLowerCase() ?? "";
    if (!raw.startsWith("content:")) return undefined;
  }
  const uris = LapisIntents.intentUris(intent) ?? [];
  const fallbackMime = intent.getType();
  const files: (OwnedSource & Lease)[] = [];
  for (const u of uris) {
    if (u !== null) files.push(buildItemSource(u, fallbackMime));
  }
  const text = LapisIntents.intentText(intent);
  if (files.length === 0 && text === null) return undefined;
  const selection = new OpenSelection(files);
  return text === null ? { selection } : { selection, text };
}

/** The intents that `read` knows, those that wait for this consumer first unless `live`, each until it is acked. The queue is in memory. */
function intents<T>(opts: Contract.Consumer, live: boolean, read: (intent: Intent, ack: () => Promise<void>) => T | undefined): Feed<T> {
  if (!opts.consumer) throw new PlatformError("UNSUPPORTED_OPTION", "consumer is required");
  application();
  return queued<T>(async (emit, signal) => {
    const seen = new Set<bigint>();
    const deliver = (id: bigint, intent: Intent | null): void => {
      if (intent === null) return;
      using _i = intent;
      if (signal.aborted || seen.has(id)) return;
      const what = read(intent, async () => { LapisIntents.ack(opts.consumer, id); });
      if (what === undefined) return;
      seen.add(id);
      emit(what);
    };
    // onIntent runs on Android's UI thread: timeout: 0 ensures Activity.onNewIntent never stalls.
    using listener = LapisIntents_Listener.implement({
      onIntent(id, intent) { deliver(id, intent); },
    }, 0).ref();
    const token = LapisIntents.addListener(listener);
    try {
      if (!live) {
        for (const id of LapisIntents.pendingIds(opts.consumer) ?? []) deliver(id, LapisIntents.pendingIntent(id));
      }
      await aborted(signal);
    } finally {
      LapisIntents.removeListener(token);
    }
  }, opts.signal);
}

export const deepLinks: typeof Contract.deepLinks = opts => intents(opts, opts.start === "live", (intent, ack) => {
  const url = extractDeepLinkUrl(intent);
  return url === undefined ? undefined : { url, ack };
});

export const openItems: typeof Contract.openItems = opts => intents<Contract.OpenItems>(opts, false, (intent, ack) => {
  const items = extractOpenItems(intent);
  return items === undefined ? undefined : { ...items, ack };
});

class SingleInstanceLease implements Lease {
  readonly isPrimary = true as const;
  readonly activations: Feed<Contract.Activation>;
  constructor(activations: Feed<Contract.Activation>) { this.activations = activations; }
  close(): Promise<void> { return this.activations.close(); }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export const acquireSingleInstance: typeof Contract.acquireSingleInstance = async () => {
  application();
  const activations = queued<Contract.Activation>(async (emit, signal) => {
    // onActivation runs on Android's UI thread: timeout: 0 ensures Activity.onNewIntent never stalls.
    using listener = LapisIntents_ActivationListener.implement({
      onActivation(rawArgs) {
        if (signal.aborted) return;
        const args: string[] = [];
        for (const a of rawArgs ?? []) if (a !== null) args.push(a);
        emit({ args });
      },
    }, 0).ref();
    const token = LapisIntents.addActivationListener(listener);
    try {
      await aborted(signal);
    } finally {
      LapisIntents.removeActivationListener(token);
    }
  });
  return new SingleInstanceLease(activations);
};

async function runDialog(message: string, isConfirm: boolean): Promise<boolean> {
  application();
  const rawAct = activity();
  if (rawAct === null) throw new PlatformError("INTERNAL", "no foreground Activity to present dialog");
  using act = new Activity(rawAct);
  if (act.isFinishing() || act.isDestroyed()) throw new PlatformError("INTERNAL", "no foreground Activity to present dialog");

  const result = Promise.withResolvers<boolean>();
  let confirmed = false;
  // DialogInterface callbacks run on Android's UI thread: timeout: 0 ensures button taps never stall the UI.
  // Resolve only in onDismiss (Android always fires onDismiss last after onClick/onCancel) so no callback is closed while still invoked.
  using onPositive = DialogInterface_OnClickListener.implement({
    onClick(d, _which) {
      d?.close();
      confirmed = true;
    },
  }, 0).ref();
  using onNegative = isConfirm ? DialogInterface_OnClickListener.implement({
    onClick(d, _which) {
      d?.close();
      confirmed = false;
    },
  }, 0).ref() : undefined;
  using onDismiss = DialogInterface_OnDismissListener.implement({
    onDismiss(d) {
      d?.close();
      result.resolve(confirmed);
    },
  }, 0).ref();

  try {
    using actCtx = act.as("android.content.Context");
    using builder = await AlertDialog_Builder.create(actCtx);
    using _m = await builder.setMessage(message);
    using _p = await builder.setPositiveButton(R_string.ok, onPositive);
    using _d = await builder.setOnDismissListener(onDismiss);
    if (onNegative !== undefined) { using _n = await builder.setNegativeButton(R_string.cancel, onNegative); }
    using _dialog = await builder.show();
    return await result.promise;
  } catch (e) {
    throw e instanceof jni.JavaException ? javaError(e) : e;
  }
}

export const alert: typeof Contract.alert = async message => {
  await runDialog(message, false);
};

export const confirm: typeof Contract.confirm = async message => runDialog(message, true);
