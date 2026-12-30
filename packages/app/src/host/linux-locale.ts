// Linux locale: language / measurement from the POSIX locale variables (then the system locale of
// org.freedesktop.locale1), the time zone from TZ then org.freedesktop.timedate1 (system bus), the 12 / 24 hour clock
// from org.gnome.desktop.interface clock-format through the XDG Settings portal, else the language's convention
// (clockFor). watchLocale follows timedate1's Timezone and the portal's SettingChanged.
import type * as Contract from "../contract.d.ts";
import type { Feed } from "@lapisui/capability-types";
import { env } from "lith:process";
import { Properties, Settings, locale1, timedate1, type DBusMatch, type DBusValue } from "../gen/linux.gen.js";
import { latest } from "@lapisui/capability-types/feed";
import { SESSION, SYSTEM } from "./linux-dbus.js";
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

function stringOf(value: DBusValue): string | undefined {
  let v: DBusValue | undefined = value;
  while (v !== undefined && v.kind === "variant") v = v.value;
  return v?.kind === "string" ? v.value : undefined;
}

async function snapshot(): Promise<Contract.Locale> {
  const system = env["LC_ALL"] || env["LC_MESSAGES"] || env["LANGUAGE"] || env["LANG"]
    ? []
    : await optional(() => locale1.proxy(SYSTEM, LOCALE, LOCALE_PATH).getLocale(), []);
  const language = languageOf(env, system);
  const timeZone = zoneOf(env["TZ"]) ?? await optional(() => timedate1.proxy(SYSTEM, TIMEDATE, TIMEDATE_PATH).getTimezone(), "") ;
  const setting = await optional(async () => stringOf(await Settings.proxy(SESSION, PORTAL, PORTAL_PATH).readOne(INTERFACE_NS, "clock-format")), undefined);
  const hour24 = clockOf(setting) ?? clockFor(language);
  return { language, timeZone: timeZone === "" ? "UTC" : timeZone, hour24, measurementSystem: measurementOf(env, language) };
}

export async function locale(): Promise<Contract.Locale> {
  return snapshot();
}
locale satisfies typeof Contract.locale;

export function watchLocale(opts?: { signal?: AbortSignal }): Feed<Contract.Locale> {
  return latest<Contract.Locale>(async (emit, signal) => {
    const matches: DBusMatch[] = [];
    let previous = JSON.stringify(await snapshot());
    const refresh = async () => {
      if (signal.aborted) return;
      const next = await snapshot();
      const key = JSON.stringify(next);
      if (key === previous) return;
      previous = key;
      emit(next);
    };
    try {
      matches.push(...await optional(async () => [await Settings.proxy(SESSION, PORTAL, PORTAL_PATH).onSettingChanged(async (ns: string, key: string) => {
        if (ns === INTERFACE_NS && key === "clock-format") await refresh();
      })], []));
      matches.push(...await optional(async () => [await Properties.proxy(SYSTEM, TIMEDATE, TIMEDATE_PATH).onPropertiesChanged(async (_iface: string, changed: ReadonlyMap<string, DBusValue>, invalidated: ReadonlyArray<string>) => {
        if (changed.has("Timezone") || invalidated.includes("Timezone")) await refresh();
      })], []));
      if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    } finally {
      for (const m of matches) await m.close();
    }
  }, opts?.signal);
}
watchLocale satisfies typeof Contract.watchLocale;
