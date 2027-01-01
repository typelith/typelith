import { latestFeed } from "@lapisui/capability-types/feed";
import type * as Contract from "../contract.d.ts";
import { sameLocale } from "./android-map.js";
import { measurementOf } from "./macos-map.js";
import { Application, LocaleObserver } from "./macos-services.js";

function snapshot(): Contract.Locale {
  const { language, timeZone, hour24, measurement } = Application.currentLocale();
  return { language, timeZone, hour24, measurementSystem: measurementOf(measurement) };
}

export const locale: typeof Contract.locale = async () => snapshot();

export const watchLocale: typeof Contract.watchLocale = opts => {
  const signal = opts?.signal;
  let observer: LocaleObserver | undefined;
  let closed = false;
  const feed = latestFeed<Contract.Locale>(async () => {
    closed = true;
    signal?.removeEventListener("abort", close);
    await observer?.close();
  });
  const close = (): Promise<void> => feed.close();
  if (signal?.aborted) void close();
  else signal?.addEventListener("abort", close, { once: true });

  // A callback keeps the process alive. Subscribe only when the first reader arrives.
  function start(): void {
    let previous = snapshot();
    observer = LocaleObserver.init(() => {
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
