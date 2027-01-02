import { latestFeed } from "@lapisui/capability-types/feed";
import { observeNotifications } from "@lapisui/capability-types/objc";
import { objc } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import * as App from "../gen/macos.gen.js";
import { sameLocale } from "./android-map.js";
import { measurementOf } from "./macos-map.js";

/** Reads BCP-47 language, hour cycle (NSDateFormatter template "j") and measurement system from an NSLocale. */
export function localeOf(value: App.NSLocale, timeZone: string): Contract.Locale {
  const raw = value.localeIdentifier;
  const language = (raw.split("@")[0] ?? raw).replace(/_/g, "-");
  const template = App.NSDateFormatter.dateFormatFromTemplateOptionsLocale("j", 0n, value) ?? "";
  // ICU literals inside single quotes (e.g. "HH 'Uhr'") are not format symbols.
  const hour24 = /[Hk]/.test(template.replace(/'[^']*'/g, ""));
  using sysObj = value.objectForKey(objc.constant("NSLocaleMeasurementSystem", "NSString"));
  const measurementSystem = measurementOf(sysObj?.as("NSString") ?? "");
  return { language, timeZone, hour24, measurementSystem };
}

function snapshot(): Contract.Locale {
  using current = App.NSLocale.autoupdatingCurrentLocale;
  using tz = App.NSTimeZone.localTimeZone;
  return localeOf(current, tz.name);
}

export const locale: typeof Contract.locale = async () => snapshot();

export const watchLocale: typeof Contract.watchLocale = opts => {
  const signal = opts?.signal;
  let observer: { close(): void } | undefined;
  let closed = false;
  const feed = latestFeed<Contract.Locale>(async () => {
    closed = true;
    signal?.removeEventListener("abort", close);
    observer?.close();
  });
  const close = (): Promise<void> => feed.close();
  if (signal?.aborted) void close();
  else signal?.addEventListener("abort", close, { once: true });

  // A callback keeps the process alive. Subscribe only when the first reader arrives.
  function start(): void {
    let previous = snapshot();
    const names = [
      objc.constant("NSCurrentLocaleDidChangeNotification", "NSString"),
      objc.constant("NSSystemTimeZoneDidChangeNotification", "NSString"),
    ];
    observer = observeNotifications(names, () => {
      if (closed) return;
      try {
        const next = snapshot();
        if (!sameLocale(previous, next)) feed.push(next);
        previous = next;
      } catch (error) { feed.fail(error); }
    });
  }
  return {
    close, [Symbol.asyncDispose]: close,
    [Symbol.asyncIterator]: () => ({
      next: () => {
        if (!closed && observer === undefined) {
          try { start(); } catch (error) { feed.fail(error); }
        }
        return feed.next();
      },
      return: () => feed.return(),
    }),
  };
};
