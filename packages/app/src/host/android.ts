// Android: @lapisui/app over `jni` of `lith:ffi` (android.jar API 29 + LapisIntents + LapisDocument).
//   info            the package name, packaging "apk"
//   dirs            getFilesDir / getCacheDir / cacheDir/tmp (created)
//   openUrl         ACTION_VIEW of http(s) / mailto / tel; false when no app handles it
//   openSettings    the app's own system settings page (ACTION_APPLICATION_DETAILS_SETTINGS)
//   locale / watchLocale  java.util.Locale + TimeZone + DateFormat.is24HourFormat; BroadcastReceiver.extend (timeout: 0)
//   launches        LapisIntents FIFO queue (onCreate + onNewIntent VIEW/SEND/args intents), ContentResolver streaming OpenedFiles
//   singleInstance  Android singleTask LapisActivity (always primary; later intents reach launches())
// Not provided by the platform (UNSUPPORTED_OS): badge count, reveal-in-file-manager, autostart.
import { jni } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { aborted, latest } from "@lapisui/capability-types/feed";
import { application } from "@typelith/bindgen-android/context";
import { ContentUriSource, ffiDocument, type DocumentReader } from "@typelith/bindgen-android/document";
import { javaError, javaErrorName } from "@typelith/bindgen-android/errors";
import {
  Context,
  DateFormat,
  File,
  Intent,
  IntentFilter,
  LapisDocument,
  LapisDocument_Callback,
  LapisIntents,
  LapisIntents_LaunchListener,
  Locale as JLocale,
  TimeZone,
  Uri,
} from "../gen/android.gen.js";
import { LOCALE_ACTIONS, SETTINGS_ACTION, measurementOf, sameLocale } from "./android-map.js";
import { LaunchHub } from "./launch-hub.js";
import { checkUrl } from "./open-url.js";

async function unsupported(): Promise<never> { throw new PlatformError("UNSUPPORTED_OS"); }
export const setBadge: typeof Contract.setBadge = unsupported;
export const revealFile: typeof Contract.revealFile = unsupported;
export const autostart: Contract.Autostart = { get: unsupported, set: unsupported };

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
    if (!start(SETTINGS_ACTION, `package:${app().getPackageName() ?? ""}`)) {
      throw new PlatformError("UNSUPPORTED_OS", "no settings activity");
    }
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

function buildItemSource(uri: Uri, fallbackMime: string | null): Contract.OpenedFile {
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

function intentToLaunch(intent: Intent): Contract.Launch {
  using _i = intent;
  const action = intent.getAction();
  const rawArgs = LapisIntents.intentArgs(intent) ?? [];
  const args: string[] = [];
  for (const a of rawArgs) if (a !== null) args.push(a);

  const urls: string[] = [];
  let hasContentView = false;
  if (action === Intent.ACTION_VIEW) {
    const raw = intent.getDataString();
    if (raw !== null && raw !== "") {
      const lower = raw.toLowerCase();
      if (lower.startsWith("content:")) hasContentView = true;
      else if (!lower.startsWith("file:")) urls.push(raw);
    }
  }

  const files: Contract.OpenedFile[] = [];
  if (action === Intent.ACTION_SEND || action === Intent.ACTION_SEND_MULTIPLE || hasContentView) {
    const fallbackMime = intent.getType();
    for (const u of LapisIntents.intentUris(intent) ?? []) {
      if (u !== null) files.push(buildItemSource(u, fallbackMime));
    }
  }

  const text = LapisIntents.intentText(intent);
  return text === null
    ? { args, urls, files, userAction: {} }
    : { args, urls, files, text, userAction: {} };
}

const androidLaunches = new LaunchHub<Intent>({
  materialize: intentToLaunch,
  pullExternal: () => {
    try { return LapisIntents.takeNext(); }
    catch (e) { throw javaError(e); }
  },
  watch(wake) {
    application();
    // onLaunch runs on Android's UI thread: timeout: 0 ensures Activity.onNewIntent never stalls.
    const listener = LapisIntents_LaunchListener.implement({
      onLaunch() { wake(); },
    }, 0).ref();
    const token = LapisIntents.addLaunchListener(listener);
    const close = async (): Promise<void> => {
      LapisIntents.removeListener(token);
      listener.close();
    };
    return { close, [Symbol.asyncDispose]: close };
  },
});

export const launches: typeof Contract.launches = opts => androidLaunches.open(opts);

export const singleInstance: typeof Contract.singleInstance = async () => {
  application();
  const close = async (): Promise<void> => {};
  return { close, [Symbol.asyncDispose]: close };
};
