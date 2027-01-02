import type * as Contract from "../contract.d.ts";
import { PlatformError, unsupported, webError, type Bytes, type Feed } from "@lapisui/capability-types";
import { latest, queued } from "@lapisui/capability-types/feed";
import { LaunchHub } from "./launch-hub.js";
import { checkUrl } from "./open-url.js";
import { dirs, openSettings, revealFile, singleInstance, autostart } from "./unsupported.js";

export { dirs, openSettings, revealFile, singleInstance, autostart };

interface WebLaunchFileHandle {
  readonly name: string;
  getFile(): Promise<File>;
}
interface WebLaunchParams {
  readonly targetURL?: string | null;
  readonly files?: readonly WebLaunchFileHandle[];
}
interface WebLaunchQueue {
  setConsumer(consumer: (params: WebLaunchParams) => void): void;
}

function webFileOf(handle: WebLaunchFileHandle): Contract.OpenedFile {
  const life = new AbortController();
  const close = async (): Promise<void> => { life.abort(); };
  return {
    name: handle.name,
    mimeType: "application/octet-stream",
    size: null,
    replay: "reopen",
    async openStream(opts) {
      const signal = opts?.signal ? AbortSignal.any([life.signal, opts.signal]) : life.signal;
      signal.throwIfAborted();
      const f = await handle.getFile();
      signal.throwIfAborted();
      return (f.stream() as unknown as ReadableStream<Bytes>).pipeThrough(new TransformStream<Bytes, Bytes>(), { signal });
    },
    close,
    [Symbol.asyncDispose]: close,
  };
}

let boundQueue: WebLaunchQueue | undefined;
const webHub = new LaunchHub<WebLaunchParams>({
  materialize(params) {
    const urls = params.targetURL ? [params.targetURL] : [];
    const files = (params.files ?? []).map(webFileOf);
    return { args: [], urls, files };
  },
});

export function launches(opts?: { signal?: AbortSignal }): Feed<Contract.Launch> {
  const queue = (globalThis.window as { launchQueue?: WebLaunchQueue } | undefined)?.launchQueue;
  if (!queue || typeof queue.setConsumer !== "function") {
    return queued(async () => { throw new PlatformError("UNSUPPORTED_OS", "window.launchQueue is not available"); }, opts?.signal);
  }
  if (boundQueue !== queue) {
    boundQueue = queue;
    queue.setConsumer(params => { webHub.enqueue(params); });
  }
  return webHub.open(opts);
}

export async function info(): Promise<Contract.AppInfo> { return { id: null, packaging: "web" }; }

export async function openUrl(url: string): Promise<boolean> {
  if (!globalThis.window?.open) unsupported();
  const target = checkUrl(url);
  const child = window.open("about:blank", "_blank");
  if (!child) return false;
  child.opener = null;
  child.location.replace(target);
  return true;
}

export async function setBadge(count: number | null) {
  try {
    if (count === null) {
      if (!globalThis.navigator?.clearAppBadge) unsupported();
      await navigator.clearAppBadge();
    } else {
      if (!Number.isSafeInteger(count) || count < 0) throw new PlatformError("UNSUPPORTED_OPTION");
      if (!globalThis.navigator?.setAppBadge) unsupported();
      await navigator.setAppBadge(count);
    }
  } catch (error) { throw webError(error); }
}

function currentLocale(): Contract.Locale {
  const { locale, timeZone, hour12 } = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions();
  return { language: locale, timeZone, hour24: hour12 === false, measurementSystem: null };
}

export async function locale() { return currentLocale(); }

export function watchLocale(opts?: { signal?: AbortSignal }): Feed<Contract.Locale> {
  if (!globalThis.window?.addEventListener) {
    return latest(async () => { unsupported(); }, opts?.signal);
  }
  let previous = currentLocale();
  return latest(async (emit, signal) => {
    function refresh() {
      const next = currentLocale();
      if (next.language === previous.language && next.timeZone === previous.timeZone && next.hour24 === previous.hour24) return;
      previous = next;
      emit(next);
    }
    window.addEventListener("languagechange", refresh, { signal });
    window.addEventListener("focus", refresh, { signal });
  }, opts?.signal);
}

launches satisfies typeof Contract.launches;
singleInstance satisfies typeof Contract.singleInstance;
info satisfies typeof Contract.info;
dirs satisfies typeof Contract.dirs;
openUrl satisfies typeof Contract.openUrl;
openSettings satisfies typeof Contract.openSettings;
setBadge satisfies typeof Contract.setBadge;
revealFile satisfies typeof Contract.revealFile;
locale satisfies typeof Contract.locale;
watchLocale satisfies typeof Contract.watchLocale;
autostart satisfies typeof Contract.autostart;
