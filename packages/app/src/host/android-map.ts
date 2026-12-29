// The pure part of @lapisui/app on Android (android.ts; unit-tested without a device).
import type * as Contract from "../contract.d.ts";

/** CLDR's measurement system of a region: the United States, Liberia and Myanmar use `us`, the United Kingdom `uk`, the rest `metric`; no region: unknown. */
export function measurementOf(country: string): Contract.Locale["measurementSystem"] {
  if (country === "") return null;
  if (country === "US" || country === "LR" || country === "MM") return "us";
  if (country === "GB") return "uk";
  return "metric";
}

export function sameLocale(a: Contract.Locale, b: Contract.Locale): boolean {
  return a.language === b.language && a.timeZone === b.timeZone && a.hour24 === b.hour24 && a.measurementSystem === b.measurementSystem;
}

/** The deep-link intent filter of the manifest names the app's own schemes: a URL of any other scheme is not "ours". */
export const SETTINGS_ACTION = "android.settings.APPLICATION_DETAILS_SETTINGS";
export const LOCALE_ACTIONS: readonly string[] = ["android.intent.action.LOCALE_CHANGED", "android.intent.action.TIMEZONE_CHANGED", "android.intent.action.TIME_SET"];
