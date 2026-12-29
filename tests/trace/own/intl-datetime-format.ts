// @tz: UTC
// Intl.DateTimeFormat (ICU4X): dateStyle / timeStyle and components in several languages, any IANA time zone (including around DST switches),
// time zone names, formatToParts, resolvedOptions, Date#toLocale*. Combinations that differ from V8 are in dev-intl-datetime-data.ts and skipped here
const moved = new Set(["es timeStyle", "ko dateStyle medium", "ko dateStyle short", "ko medium+short", "ko 2-digit", "zh-Hant dateStyle full"]);
const locs = ["en", "de", "fr", "es", "ru", "ja", "ko", "zh-Hans", "zh-Hant", "ar"];
const t0 = Date.UTC(2024, 2, 10, 15, 4, 5, 123);
const zones = ["America/New_York", "Europe/Berlin", "Asia/Tokyo", "Australia/Sydney", "America/Sao_Paulo", "UTC", "+05:30"];
for (const loc of locs) {
  for (const ds of ["full", "long", "medium", "short"] as const) {
    if (moved.has(`${loc} dateStyle ${ds}`)) continue;
    console.log(loc, ds, new Intl.DateTimeFormat(loc, { dateStyle: ds, timeZone: "Europe/Berlin" }).format(t0));
  }
  for (const ts of ["medium", "short"] as const) {
    if (moved.has(`${loc} timeStyle`)) continue;
    console.log(loc, ts, new Intl.DateTimeFormat(loc, { timeStyle: ts, timeZone: "Asia/Tokyo" }).format(t0));
  }
  if (!moved.has(`${loc} medium+short`)) console.log(loc, "medium+short", new Intl.DateTimeFormat(loc, { dateStyle: "medium", timeStyle: "short", timeZone: "America/New_York" }).format(t0));
  const comps: Intl.DateTimeFormatOptions[] = [
    { year: "numeric", month: "long", day: "numeric" }, { month: "short", day: "numeric" }, { year: "numeric", month: "2-digit", day: "2-digit" },
    { weekday: "long" }, { hour: "numeric", minute: "2-digit" }, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false },
    { month: "long" },
  ];
  if (loc === "ko") comps.splice(2, 1);
  for (const o of comps) console.log(loc, JSON.stringify(o), new Intl.DateTimeFormat(loc, { ...o, timeZone: "UTC" }).format(t0));
}
// IANA time zones: offsets and DST
const instants = [Date.UTC(2024, 0, 15, 12), Date.UTC(2024, 6, 15, 12), Date.UTC(2024, 2, 10, 6, 59), Date.UTC(2024, 2, 10, 7, 0), Date.UTC(1970, 0, 1), Date.UTC(2038, 0, 19, 3, 14, 8)];
for (const z of zones) {
  const f = new Intl.DateTimeFormat("en", { timeZone: z, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "shortOffset" });
  console.log(z, f.resolvedOptions().timeZone, instants.map((t) => f.format(t)).join(" | "));
}
for (const tzn of ["long", "shortOffset", "longOffset"] as const) {
  console.log(tzn, ["America/New_York", "Europe/Berlin", "Asia/Tokyo"].map((z) => new Intl.DateTimeFormat("en", { timeZone: z, hour: "numeric", timeZoneName: tzn }).format(instants[1]!)).join(" | "));
}
console.log(["america/new_york", "US/Pacific", "Etc/UTC", "GMT", "-0800"].map((z) => new Intl.DateTimeFormat("en", { timeZone: z }).resolvedOptions().timeZone).join());
// formatToParts
console.log(JSON.stringify(new Intl.DateTimeFormat("en", { dateStyle: "full", timeStyle: "short", timeZone: "America/New_York" }).formatToParts(t0)));
console.log(JSON.stringify(new Intl.DateTimeFormat("de", { day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "numeric", timeZone: "Europe/Berlin" }).formatToParts(t0)));
// resolvedOptions
console.log(JSON.stringify(new Intl.DateTimeFormat("de", { dateStyle: "long", timeZone: "Europe/Berlin" }).resolvedOptions()));
console.log(JSON.stringify(new Intl.DateTimeFormat("en", { hour: "numeric", timeZone: "Asia/Tokyo" }).resolvedOptions()));
console.log(JSON.stringify(new Intl.DateTimeFormat("ja", { hour: "numeric", hour12: true, timeZone: "UTC" }).resolvedOptions()));
// Date#toLocale*
const d = new Date(t0);
for (const loc of ["en", "fr"]) {
  console.log(loc, d.toLocaleString(loc, { timeZone: "Australia/Sydney" }), "|", d.toLocaleDateString(loc, { timeZone: "Asia/Tokyo" }), "|", d.toLocaleTimeString(loc, { timeZone: "Europe/Berlin" }));
}
console.log(Intl.DateTimeFormat.supportedLocalesOf(["de-AT", "es-MX", "ko-KR"]).join());
const bad: (() => unknown)[] = [
  () => new Intl.DateTimeFormat("en", { timeZone: "Mars/Base" }),
  () => new Intl.DateTimeFormat("en", { dateStyle: "short", hour: "numeric" }),
  () => new Intl.DateTimeFormat("en", { timeZone: "UTC" }).format(NaN),
];
for (const f of bad) {
  try {
    console.log("ok", f());
  } catch (e) {
    console.log((e as Error).name, (e as Error).message);
  }
}
