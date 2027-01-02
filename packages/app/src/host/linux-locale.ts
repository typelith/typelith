// Linux locale: language / measurement from the POSIX locale variables (then the system locale of
// org.freedesktop.locale1), the time zone from TZ then org.freedesktop.timedate1 (system bus), the 12 / 24 hour clock
// from org.gnome.desktop.interface clock-format through the XDG Settings portal, else the language's convention
// (clockFor). watchLocale follows timedate1's Timezone and the portal's SettingChanged.
import type { dbus } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import type { Feed } from "@lapisui/capability-types";
import { env } from "lith:process";
import { listen, sessionBus, systemBus } from "@typelith/bindgen-dbus/bus";
import { Properties, Settings, locale1, timedate1 } from "../gen/linux.gen.js";
import { latest } from "@lapisui/capability-types/feed";
import { clockFor, clockOf, languageOf, measurementOf, zoneOf } from "./linux-map.js";

const PORTAL = "org.freedesktop.portal.Desktop";
const PORTAL_PATH = "/org/freedesktop/portal/desktop";
const TIMEDATE = "org.freedesktop.timedate1";
const TIMEDATE_PATH = "/org/freedesktop/timedate1";
const LOCALE = "org.freedesktop.locale1";
const LOCALE_PATH = "/org/freedesktop/locale1";
const INTERFACE_NS = "org.gnome.desktop.interface";

/** `work()`, or `fallback` when the service is not there or does not know the value. */
async function optional<T>(work: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await work();
  } catch {
    return fallback;
  }
}

function stringOf(value: dbus.Variant): string | undefined {
  let v: dbus.Variant = value;
  while (v.signature === "v") v = v.get("v");
  return v.signature === "s" ? v.get("s") : undefined;
}

async function snapshot(): Promise<Contract.Locale> {
  const system = env["LC_ALL"] || env["LC_MESSAGES"] || env["LANGUAGE"] || env["LANG"]
    ? []
    : await optional(async () => new locale1(await systemBus(), LOCALE, LOCALE_PATH).getLocale(), []);
  const language = languageOf(env, system);
  const timeZone = zoneOf(env["TZ"]) ?? await optional(async () => new timedate1(await systemBus(), TIMEDATE, TIMEDATE_PATH).getTimezone(), "");
  const setting = await optional(async () => stringOf(await new Settings(await sessionBus(), PORTAL, PORTAL_PATH).readOne(INTERFACE_NS, "clock-format")), undefined);
  const hour24 = clockOf(setting) ?? clockFor(language);
  return { language, timeZone: timeZone === "" ? "UTC" : timeZone, hour24, measurementSystem: measurementOf(env, language) };
}

export async function locale(): Promise<Contract.Locale> {
  return snapshot();
}
locale satisfies typeof Contract.locale;

export function watchLocale(opts?: { signal?: AbortSignal }): Feed<Contract.Locale> {
  return latest<Contract.Locale>(async (emit, signal) => {
    let previous = JSON.stringify(await snapshot());
    const refresh = async () => {
      if (signal.aborted) return;
      const next = await snapshot();
      const key = JSON.stringify(next);
      if (key === previous) return;
      previous = key;
      emit(next);
    };
    const watch = async <T>(open: () => Promise<dbus.Signals<T>>, on: (value: T) => Promise<void>) => {
      const signals = await optional(open, undefined);
      if (signals !== undefined) await listen(signals, on);
    };
    const settings = watch(
      async () => new Settings(await sessionBus(), PORTAL, PORTAL_PATH).onSettingChanged({ signal }),
      async ([ns, key]) => { if (ns === INTERFACE_NS && key === "clock-format") await refresh(); },
    );
    const props = watch(
      async () => new Properties(await systemBus(), TIMEDATE, TIMEDATE_PATH).onPropertiesChanged({ signal }),
      async ([, changed, invalidated]) => { if (changed.has("Timezone") || invalidated.includes("Timezone")) await refresh(); },
    );
    await Promise.all([settings, props]);
    if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
  }, opts?.signal);
}
watchLocale satisfies typeof Contract.watchLocale;
