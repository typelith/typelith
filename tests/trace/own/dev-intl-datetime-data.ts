// @deviation: #38 — Native DateTimeFormat uses ICU4X 2.4 semantic field sets and CLDR 49 data: date formats, numeric field widths and time zone names of some languages differ from V8 (ICU4C availableFormats); h24 hour-minute is zero-padded in some languages; BCE and five-digit years
// @tz: UTC
const t0 = Date.UTC(2024, 2, 10, 15, 4, 5, 123);
const show = (label: string, loc: string, o: Intl.DateTimeFormatOptions, t: number = t0): void => {
  console.log(label, loc, new Intl.DateTimeFormat(loc, o).format(t));
};
// { year, month: "short" }: ICU4X's "year-month" field set uses numeric months in de / ja / ko / ar
for (const loc of ["en", "de", "fr", "es", "ru", "ja", "ko", "zh-Hans", "zh-Hant", "ar"]) show("year+month:short", loc, { year: "numeric", month: "short", timeZone: "UTC" });
// es pads the 24-hour hour; ko date styles; zh-Hant full
for (const ts of ["medium", "short"] as const) show("es timeStyle " + ts, "es", { timeStyle: ts, timeZone: "Asia/Tokyo" });
for (const ds of ["medium", "short"] as const) show("ko dateStyle " + ds, "ko", { dateStyle: ds, timeZone: "Europe/Berlin" });
show("ko medium+short", "ko", { dateStyle: "medium", timeStyle: "short", timeZone: "America/New_York" });
show("ko 2-digit", "ko", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "UTC" });
show("zh-Hant full", "zh-Hant", { dateStyle: "full", timeZone: "Europe/Berlin" });
// only numeric year, month, day: de / ja pad (V8 does not), fr / ru pad on both sides
for (const loc of ["de", "ja", "fr", "ru"]) show("numeric date", loc, { timeZone: "Asia/Tokyo" }, Date.UTC(2024, 2, 5));
// time zones: canonical names are ICU4X's (Asia/Kolkata; V8 has the old Asia/Calcutta); longGeneric names
console.log(new Intl.DateTimeFormat("en", { timeZone: "Asia/Kolkata" }).resolvedOptions().timeZone, new Intl.DateTimeFormat("en", { timeZone: "Asia/Calcutta" }).resolvedOptions().timeZone);
show("longGeneric", "en", { timeZone: "Asia/Tokyo", hour: "numeric", timeZoneName: "longGeneric" });
// with only a time zone name there is no comma between the default date and the name (zh puts the name first); the long name of +00:00 is GMT+00:00 (V8: Greenwich Mean Time)
show("zone only", "en-US", { timeZone: "UTC", timeZoneName: "long" });
show("zone only", "zh-CN", { timeZone: "+08:00", timeZoneName: "long" });
show("zone+hour", "zh-CN", { timeZone: "UTC", timeZoneName: "long", year: "numeric", month: "numeric", day: "numeric", hour: "numeric" });
show("+00:00", "en-US", { timeZone: "+00:00", timeZoneName: "short", hour: "numeric", minute: "numeric" });
show("+00:00", "en-US", { timeZone: "+00:00", timeZoneName: "long" });
console.log(JSON.stringify(new Intl.DateTimeFormat("zh-CN", { weekday: "short", hour: "numeric", timeZone: "+08:00", timeZoneName: "long" }).formatToParts(t0)));
// hour cycle: h24 { hour: "numeric", minute } pads in fr / de / en-GB / zh and others (V8's k skeleton does not: 9:07); zh hour: "numeric" uses CLDR's "HH"; zh hour12 style does not pad
const h0 = Date.UTC(2020, 0, 2, 0, 30);
show("h24 hm", "fr", { hour: "numeric", minute: "numeric", hourCycle: "h24", timeZone: "UTC" }, Date.UTC(2020, 0, 2, 9, 7));
show("hour numeric", "zh-CN", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }, h0);
show("hour12 style", "zh-CN", { dateStyle: "short", timeStyle: "short", hour12: true, timeZone: "UTC" });
// years: BCE (V8 uses the era year without an era and pads two-digit years) and five-digit years in short style
for (const y of [-5, 12345]) show("year " + y, "en-US", { dateStyle: "short", timeZone: "UTC" }, Date.UTC(y, 0, 1));
show("year -5", "en-US", { dateStyle: "medium", timeZone: "UTC" }, Date.UTC(-5, 0, 1));
