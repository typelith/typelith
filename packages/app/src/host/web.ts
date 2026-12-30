import type * as Contract from "../contract.d.ts";
import { PlatformError, unsupported, webError, type Feed } from "@lapisui/capability-types";
import { checkUrl } from "./open-url.js";
import {
  openSettings, revealFile, deepLinks, openItems, acquireSingleInstance,
  autostartStatus, setAutostart, requestReview, beginCompletion,
} from "./unsupported.js";

export {
  openSettings, revealFile, deepLinks, openItems, acquireSingleInstance,
  autostartStatus, setAutostart, requestReview, beginCompletion,
};

export async function info(): Promise<Contract.AppInfo> { return { id: null, packaging: "web" }; }
export async function dirs(): Promise<null> { return null; }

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

export async function alert(message: string) {
  if (!globalThis.window?.alert) unsupported();
  window.alert(message);
}

export async function confirm(message: string) {
  if (!globalThis.window?.confirm) unsupported();
  return window.confirm(message);
}

function currentLocale(): Contract.Locale {
  const { locale, timeZone, hour12 } = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions();
  return { language: locale, timeZone, hour24: hour12 === false, measurementSystem: null };
}

export async function locale() { return currentLocale(); }

export function watchLocale(opts?: { signal?: AbortSignal }): Feed<Contract.Locale> {
  if (!globalThis.window?.addEventListener) unsupported();
  const signal = opts?.signal;
  let closed = false;
  let previous = currentLocale();
  let latest: Contract.Locale | undefined;
  let wake: (() => void) | undefined;
  function refresh() {
    const next = currentLocale();
    if (next.language === previous.language && next.timeZone === previous.timeZone && next.hour24 === previous.hour24) return;
    previous = latest = next;
    wake?.();
  }
  async function close() {
    if (closed) return;
    closed = true;
    window.removeEventListener("languagechange", refresh);
    window.removeEventListener("focus", refresh);
    signal?.removeEventListener("abort", close);
    wake?.();
  }
  window.addEventListener("languagechange", refresh);
  window.addEventListener("focus", refresh);
  signal?.addEventListener("abort", close);
  if (signal?.aborted) void close();
  async function* changes() {
    try {
      while (!closed) {
        if (!latest) await new Promise<void>(resolve => { wake = resolve; });
        if (closed || !latest) break;
        const value = latest;
        latest = undefined;
        yield value;
      }
    } finally { await close(); }
  }
  const iterator = changes();
  return { close, [Symbol.asyncDispose]: close, [Symbol.asyncIterator]: () => iterator };
}

info satisfies typeof Contract.info;
dirs satisfies typeof Contract.dirs;
openUrl satisfies typeof Contract.openUrl;
openSettings satisfies typeof Contract.openSettings;
setBadge satisfies typeof Contract.setBadge;
revealFile satisfies typeof Contract.revealFile;
deepLinks satisfies typeof Contract.deepLinks;
openItems satisfies typeof Contract.openItems;
acquireSingleInstance satisfies typeof Contract.acquireSingleInstance;
autostartStatus satisfies typeof Contract.autostartStatus;
setAutostart satisfies typeof Contract.setAutostart;
requestReview satisfies typeof Contract.requestReview;
locale satisfies typeof Contract.locale;
watchLocale satisfies typeof Contract.watchLocale;
beginCompletion satisfies typeof Contract.beginCompletion;
alert satisfies typeof Contract.alert;
confirm satisfies typeof Contract.confirm;
