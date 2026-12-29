// @tz: UTC
// Intl.DateTimeFormat: dateStyle / timeStyle in en-US and zh-CN, component options, hour12 / hourCycle, time zones (UTC, fixed offset, local), formatToParts,
// toLocale*, defaults, locale matching and errors. Where native (ICU4X) differs from V8 see dev-intl-datetime-data.ts: zh-CN hour12 style and
// hour: "numeric", the default date with only a time zone name, the long name of +00:00, h24 hour-minute padding, BCE and five-digit years in short style
const d = new Date(Date.UTC(2020, 0, 2, 15, 4, 5, 6));
const times = [d.getTime(), Date.UTC(1999, 11, 31, 0, 0, 9), Date.UTC(2024, 6, 15, 12, 30), Date.UTC(-5, 0, 1), Date.UTC(12345, 5, 6, 7, 8, 9)];
const styles: ("short" | "medium" | "long" | "full")[] = ["short", "medium", "long", "full"];
for (const loc of ["en-US", "zh-CN"]) {
  for (const ds of styles) console.log(loc, ds, times.filter((t, i) => ds !== "short" || i < 3).map((t) => new Intl.DateTimeFormat(loc, { dateStyle: ds, timeZone: "UTC" }).format(t)).join(" | "));
  for (const ts of styles) console.log(loc, ts, times.map((t) => new Intl.DateTimeFormat(loc, { timeStyle: ts, timeZone: "UTC" }).format(t)).join(" | "));
  for (const ds of styles) for (const ts of styles) {
    console.log(loc, ds, ts, new Intl.DateTimeFormat(loc, { dateStyle: ds, timeStyle: ts, timeZone: "UTC" }).format(d), "|",
      loc === "zh-CN" ? "-" : new Intl.DateTimeFormat(loc, { dateStyle: ds, timeStyle: ts, timeZone: "UTC", hour12: true }).format(d), "|",
      new Intl.DateTimeFormat(loc, { dateStyle: ds, timeStyle: ts, timeZone: "UTC", hourCycle: "h23" }).format(d));
  }
  console.log(new Intl.DateTimeFormat(loc, { timeZone: "UTC" }).format(d), d.toLocaleString(loc, { timeZone: "UTC" }), d.toLocaleDateString(loc, { timeZone: "UTC" }),
    d.toLocaleTimeString(loc, { timeZone: "UTC" }), d.toLocaleTimeString(loc, { weekday: "long" }), d.toLocaleDateString(loc, { hour: "numeric" }), d.toLocaleString(loc, { month: "long" }));
  console.log(new Intl.DateTimeFormat(loc, { weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short", timeZone: "UTC" }).format(d));
  for (const z of ["UTC", "+08:00", "-05:30", "+00:00", "+0800", "+08", "utc", "Etc/UTC", "GMT"]) {
    const f = new Intl.DateTimeFormat(loc, { timeZone: z, timeZoneName: "short", hour: "numeric", minute: "numeric" });
    const g = new Intl.DateTimeFormat(loc, { timeZone: z, timeZoneName: "long", year: "numeric", month: "numeric", day: "numeric", hour: "numeric" });
    console.log(loc, z, f.format(d), "|", z === "+00:00" ? "-" : g.format(d), "|", f.resolvedOptions().timeZone);
  }
  console.log(JSON.stringify(new Intl.DateTimeFormat(loc, { weekday: "short", hour: "numeric", timeZone: "+08:00", timeZoneName: "long" }).formatToParts(d)));
  console.log(JSON.stringify(new Intl.DateTimeFormat(loc, { dateStyle: "long", timeStyle: "short", timeZone: "UTC" }).formatToParts(d)));
  for (const h of [0, 1, 11, 12, 13, 23]) {
    const t = Date.UTC(2020, 0, 2, h, 30);
    const cycles: Intl.DateTimeFormatOptions[] = loc === "zh-CN" ? [{ hour12: true }, { hourCycle: "h11" }, { hourCycle: "h12" }]
      : [{}, { hour12: true }, { hour12: false }, { hourCycle: "h11" }, { hourCycle: "h12" }, { hourCycle: "h23" }];
    console.log(loc, h, cycles.map((o) =>
      new Intl.DateTimeFormat(loc, { hour: "numeric", minute: "2-digit", timeZone: "UTC", ...o }).format(t)).join(" | "));
  }
}
// locales: aliases, lists, letter case, default
for (const l of ["en", "en-us", "EN-US", "zh", "zh-cn", "zh-Hans", "zh-hans-cn"]) console.log(l, new Intl.DateTimeFormat(l, { timeZone: "UTC" }).resolvedOptions().locale, new Intl.DateTimeFormat(l, { dateStyle: "medium", timeZone: "UTC" }).format(d));
console.log(new Intl.DateTimeFormat(["xx", "zh"], { timeZone: "UTC" }).resolvedOptions().locale, new Intl.DateTimeFormat([], { timeZone: "UTC" }).resolvedOptions().locale,
  new Intl.DateTimeFormat(undefined, { timeZone: "UTC" }).resolvedOptions().locale, Intl.DateTimeFormat.supportedLocalesOf(["zh-CN", "en"]).join());
const r = new Intl.DateTimeFormat("zh-CN", { timeZone: "UTC" }).resolvedOptions();
console.log(r.locale, r.calendar, r.numberingSystem, r.timeZone);
// errors
const bad: (() => unknown)[] = [
  () => new Intl.DateTimeFormat("en_US"), () => new Intl.DateTimeFormat(""), () => new Intl.DateTimeFormat("en", { dateStyle: "short", month: "long" }),
  () => new Intl.DateTimeFormat("en", { timeZone: "Mars/Base" }), () => new Intl.DateTimeFormat("en", { timeZone: "UTC" }).format(NaN),
  () => new Intl.DateTimeFormat("en", { timeZone: "UTC" }).format(8.64e15 + 1), () => d.toLocaleDateString("en", { timeStyle: "short" }),
  () => d.toLocaleTimeString("en", { dateStyle: "short" }),
];
for (const f of bad) {
  try {
    console.log("ok", f());
  } catch (e) {
    console.log(e instanceof RangeError ? "RangeError" : e instanceof TypeError ? "TypeError" : "other");
  }
}
console.log(new Date(NaN).toLocaleString(), new Date(NaN).toLocaleDateString("zh-CN"), new Intl.DateTimeFormat("en", { timeZone: "UTC" }).format(new Date(0)), new Intl.DateTimeFormat().format() !== "");
// format is a bound function
const df = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeZone: "UTC" });
console.log([0, 1e12, d.getTime()].map(df.format).join(" "), df.format === df.format);
