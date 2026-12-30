import { ContentUriSource } from "@typelith/bindgen-android/document";
// Android: @lapisui/app over the real JNI bridge (@typelith/bindgen-android). The bindings (../gen/android.gen.ts) are
// `lith bindgen android` of bindgen/android/gen.sh (android.jar API 29 + LapisIntents + LapisDocument).
//   info          the package name, packaging "apk"
//   dirs          getFilesDir / getCacheDir / cacheDir/tmp (created)
//   openUrl       ACTION_VIEW of http(s) / mailto / tel; false when no app handles it
//   openSettings  the app's own system settings page (ACTION_APPLICATION_DETAILS_SETTINGS); "accepted" once started
//   locale / watchLocale  java.util.Locale + TimeZone + DateFormat.is24HourFormat; woven BroadcastReceiver
//   deepLinks     LapisIntents queue (onCreate + onNewIntent VIEW intents for non-file/content schemes), per-consumer ack; the queue is in memory, so what is not acked goes with the process
//   openItems     LapisIntents queue (SEND / SEND_MULTIPLE / VIEW content://), ContentResolver streaming Sources with Lease
//   acquireSingleInstance  Android singleTask LapisActivity + onNewIntent activation handoff (always isPrimary: true on mobile)
//   alert / confirm        framework AlertDialog via LapisHost.showDialog on LapisActivity
// NOT_IMPLEMENTED: in-app review (a Play service) and completion tasks (a short foreground service). Not provided by the
// platform (UNSUPPORTED_OS): badge count, reveal-in-file-manager. autostart answers "unsupported".
import type * as Contract from "../contract.d.ts";
import { closeOwned, PlatformError, type Feed, type Lease, type OwnedSource } from "@lapisui/capability-types";
import { DateFormat, File, Intent, IntentFilter, LapisDocument, LapisHost, LapisIntents, Lith_android_content_BroadcastReceiver, Locale as JLocale, TimeZone, Uri, type Context } from "../gen/android.gen.js";
import { applicationContext } from "./android-bridge.js";
import { LOCALE_ACTIONS, SETTINGS_ACTION, measurementOf, sameLocale } from "./android-map.js";
import { checkUrl } from "./open-url.js";
import { latest, queued } from "@lapisui/capability-types/feed";
async function unsupported(): Promise<never> { throw new PlatformError("UNSUPPORTED_OS"); }
export const setBadge: typeof Contract.setBadge = unsupported;
export const revealFile: typeof Contract.revealFile = unsupported;
export const autostartStatus: typeof Contract.autostartStatus = async () => "unsupported";
export const setAutostart: typeof Contract.setAutostart = async () => "unsupported";
async function unwritten(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }
export const requestReview: typeof Contract.requestReview = unwritten;
export const beginCompletion: typeof Contract.beginCompletion = unwritten;

const FLAG_ACTIVITY_NEW_TASK = 0x10000000;
const ACTION_VIEW = "android.intent.action.VIEW";
const ACTION_SEND = "android.intent.action.SEND";
const ACTION_SEND_MULTIPLE = "android.intent.action.SEND_MULTIPLE";
const DISPLAY_NAME = "_display_name";
const SIZE = "_size";

export const info: typeof Contract.info = async () => ({ id: applicationContext().getPackageName() ?? null, packaging: "apk" });

export const dirs: typeof Contract.dirs = async () => {
  const app = applicationContext();
  const path = (dir: File | undefined): string => {
    if (dir === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
    try { return dir.getAbsolutePath() ?? ""; } finally { void dir.close(); }
  };
  const data = path(app.getFilesDir());
  const cache = path(app.getCacheDir());
  const tmp = File.initStringString(cache, "tmp");
  try { tmp.mkdirs(); return { data, cache, temp: tmp.getAbsolutePath() ?? `${cache}/tmp` }; } finally { void tmp.close(); }
};

function start(app: Context, action: string, uriText: string): boolean {
  const uri = Uri.parse(uriText);
  if (uri === undefined) throw new PlatformError("INTERNAL");
  const intent = Intent.initStringUri(action, uri);
  try {
    intent.addFlags(FLAG_ACTIVITY_NEW_TASK);
    app.startActivity(intent);
    return true;
  } catch (error) {
    if (error instanceof Error && /ActivityNotFoundException/.test(error.message)) return false;
    throw error;
  } finally {
    void intent.close();
    void uri.close();
  }
}

export const openUrl: typeof Contract.openUrl = async url => start(applicationContext(), ACTION_VIEW, checkUrl(url));

export const openSettings: typeof Contract.openSettings = async () => {
  const app = applicationContext();
  return start(app, SETTINGS_ACTION, `package:${app.getPackageName() ?? ""}`) ? "accepted" : "declined";
};

function currentLocale(app: Context): Contract.Locale {
  const locale = JLocale.getDefault();
  const zone = TimeZone.getDefault();
  try {
    return {
      language: locale?.toLanguageTag() ?? "und",
      timeZone: zone?.getID() ?? "UTC",
      hour24: DateFormat.is24HourFormat(app),
      measurementSystem: measurementOf(locale?.getCountry() ?? ""),
    };
  } finally {
    void locale?.close();
    void zone?.close();
  }
}

export const locale: typeof Contract.locale = async () => currentLocale(applicationContext());

export const watchLocale: typeof Contract.watchLocale = opts => latest<Contract.Locale>(async (emit, signal) => {
  const app = applicationContext();
  let previous = currentLocale(app);
  const receiver = Lith_android_content_BroadcastReceiver.from((context, intent) => {
    if (context !== undefined) void context.close();
    if (intent !== undefined) void intent.close();
    if (signal.aborted) return;
    const next = currentLocale(app);
    if (sameLocale(previous, next)) return;
    previous = next;
    emit(next);
  });
  const filter = IntentFilter.initString(LOCALE_ACTIONS[0]!);
  try {
    for (const action of LOCALE_ACTIONS.slice(1)) filter.addAction(action);
    void app.registerReceiver(receiver, filter)?.close();
  } finally {
    void filter.close();
  }
  try {
    await waitAbort(signal);
  } finally {
    app.unregisterReceiver(receiver);
    await receiver.close();
  }
}, opts?.signal);

function extractDeepLinkUrl(intent: Intent): string | undefined {
  if (intent.getAction() !== ACTION_VIEW) return undefined;
  const raw = intent.getDataString();
  if (raw === undefined || raw === "") return undefined;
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

function buildItemSource(app: Context, uri: Uri, fallbackMime: string | undefined): OwnedSource & Lease {
  const cr = app.getContentResolver();
  let name = uri.getLastPathSegment() ?? "item";
  let size: number | null = null;
  let mimeType = fallbackMime ?? "application/octet-stream";
  if (cr !== undefined) {
    try {
      const resolvedMime = cr.getType(uri);
      if (resolvedMime !== undefined && resolvedMime !== "") mimeType = resolvedMime;
      const cursor = cr.query(uri, [DISPLAY_NAME, SIZE], undefined, undefined, undefined);
      if (cursor !== undefined) {
        try {
          if (cursor.moveToFirst()) {
            const nameIdx = cursor.getColumnIndex(DISPLAY_NAME);
            if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
              const dn = cursor.getString(nameIdx);
              if (dn !== undefined && dn !== "") name = dn;
            }
            const sizeIdx = cursor.getColumnIndex(SIZE);
            if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) size = Number(cursor.getLong(sizeIdx));
          }
        } finally {
          closeOwned(cursor);
        }
      }
    } finally {
      void cr.close();
    }
  }
  return new ContentUriSource<Uri>(u => LapisDocument.at(app, u), uri, name, mimeType, size, "item lease is closed");
}

function extractOpenItems(app: Context, intent: Intent): Pick<Contract.OpenItems, "selection" | "text"> | undefined {
  const action = intent.getAction();
  if (action !== ACTION_SEND && action !== ACTION_SEND_MULTIPLE && action !== ACTION_VIEW) return undefined;
  if (action === ACTION_VIEW) {
    const raw = intent.getDataString()?.toLowerCase() ?? "";
    if (!raw.startsWith("content:")) return undefined;
  }
  const uris = LapisIntents.intentUris(intent) ?? [];
  const fallbackMime = intent.getType();
  const files: (OwnedSource & Lease)[] = [];
  for (const u of uris) {
    if (u !== undefined) files.push(buildItemSource(app, u, fallbackMime));
  }
  const text = LapisIntents.intentText(intent);
  if (files.length === 0 && text === undefined) return undefined;
  const selection = new OpenSelection(files);
  return text === undefined ? { selection } : { selection, text };
}

function waitAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>(resolve => { signal.addEventListener("abort", () => resolve(), { once: true }); });
}

export const deepLinks: typeof Contract.deepLinks = opts => {
  if (!opts.consumer) throw new PlatformError("UNSUPPORTED_OPTION", "consumer is required");
  applicationContext();
  return queued<Contract.DeepLink & { ack(): Promise<void> }>(async (emit, signal) => {
    const seen = new Set<bigint>();
    const deliver = (id: bigint, intent: Intent | undefined): void => {
      if (intent === undefined) return;
      try {
        if (signal.aborted || seen.has(id)) return;
        const url = extractDeepLinkUrl(intent);
        if (url === undefined) return;
        seen.add(id);
        emit({ url, ack: async () => { LapisIntents.ack(opts.consumer, id); } });
      } finally {
        void intent.close();
      }
    };
    const token = LapisIntents.addListener((id, intent) => { deliver(id, intent); });
    try {
      if (opts.start !== "live") {
        for (const id of LapisIntents.pendingIds(opts.consumer) ?? []) {
          deliver(id, LapisIntents.pendingIntent(id));
        }
      }
      await waitAbort(signal);
    } finally {
      LapisIntents.removeListener(token);
    }
  }, opts.signal);
};

export const openItems: typeof Contract.openItems = opts => {
  if (!opts.consumer) throw new PlatformError("UNSUPPORTED_OPTION", "consumer is required");
  const app = applicationContext();
  return queued<Contract.OpenItems>(async (emit, signal) => {
    const seen = new Set<bigint>();
    const deliver = (id: bigint, intent: Intent | undefined): void => {
      if (intent === undefined) return;
      try {
        if (signal.aborted || seen.has(id)) return;
        const items = extractOpenItems(app, intent);
        if (items === undefined) return;
        seen.add(id);
        emit({ ...items, ack: async () => { LapisIntents.ack(opts.consumer, id); } });
      } finally {
        void intent.close();
      }
    };
    const token = LapisIntents.addListener((id, intent) => { deliver(id, intent); });
    try {
      for (const id of LapisIntents.pendingIds(opts.consumer) ?? []) {
        deliver(id, LapisIntents.pendingIntent(id));
      }
      await waitAbort(signal);
    } finally {
      LapisIntents.removeListener(token);
    }
  }, opts.signal);
};

class SingleInstanceLease implements Lease {
  readonly isPrimary = true as const;
  readonly activations: Feed<Contract.Activation>;
  constructor(activations: Feed<Contract.Activation>) { this.activations = activations; }
  close(): Promise<void> { return this.activations.close(); }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export const acquireSingleInstance: typeof Contract.acquireSingleInstance = async () => {
  applicationContext();
  const activations = queued<Contract.Activation>(async (emit, signal) => {
    const token = LapisIntents.addActivationListener(rawArgs => {
      if (signal.aborted) return;
      const args: string[] = [];
      for (const a of rawArgs ?? []) if (a !== undefined) args.push(a);
      emit({ args });
    });
    try {
      await waitAbort(signal);
    } finally {
      LapisIntents.removeActivationListener(token);
    }
  });
  return new SingleInstanceLease(activations);
};

function runDialog(message: string, isConfirm: boolean): Promise<boolean> {
  applicationContext();
  return new Promise<boolean>((resolve, reject) => {
    const started = LapisHost.showDialog(message, isConfirm, (confirmed, error) => {
      if (error !== undefined && error !== "") reject(new PlatformError("INTERNAL", error));
      else resolve(confirmed);
    });
    if (!started) reject(new PlatformError("INTERNAL", "no foreground Activity to present dialog"));
  });
}

export const alert: typeof Contract.alert = async message => {
  await runDialog(message, false);
};

export const confirm: typeof Contract.confirm = async message => runDialog(message, true);
