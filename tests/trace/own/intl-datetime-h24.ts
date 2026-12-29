// @tz: UTC
// hourCycle h24 of Intl.DateTimeFormat: the midnight hour is written 24 (width unchanged), other hours as in h23; both the option and -u-hc-h24 count,
// hour12 takes precedence over hourCycle; resolvedOptions reports h24
const ts = [Date.UTC(2020, 0, 2, 0, 30, 5), Date.UTC(2020, 0, 2, 0, 0, 0), Date.UTC(2020, 0, 2, 13, 5, 9), Date.UTC(2020, 0, 2, 9, 7, 0)];
const show = (label: string, loc: string, o: Intl.DateTimeFormatOptions): void => {
  const f = new Intl.DateTimeFormat(loc, o);
  const r = f.resolvedOptions();
  console.log(label, loc, ts.map((t) => f.format(t)).join(" | "), r.hourCycle, r.hour12, r.locale);
};
show("numeric+min", "en-US", { hour: "numeric", minute: "2-digit", hourCycle: "h24", timeZone: "UTC" });
show("2-digit", "en-US", { hour: "2-digit", hourCycle: "h24", timeZone: "UTC" });
show("2-digit+min+sec", "en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h24", timeZone: "UTC" });
show("numeric", "en-US", { hour: "numeric", hourCycle: "h24", timeZone: "UTC" });
show("extension", "en-US-u-hc-h24", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
show("timeStyle short", "en-US", { timeStyle: "short", hourCycle: "h24", timeZone: "UTC" });
show("timeStyle medium", "en-GB", { timeStyle: "medium", hourCycle: "h24", timeZone: "UTC" });
show("date+time", "en-US", { dateStyle: "medium", timeStyle: "short", hourCycle: "h24", timeZone: "UTC" });
show("zone", "en-US", { hour: "numeric", minute: "numeric", hourCycle: "h24", timeZone: "UTC", timeZoneName: "short" });
show("offset", "en-US", { hour: "numeric", minute: "numeric", hourCycle: "h24", timeZone: "+05:30" });
show("fr", "fr", { hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h24", timeZone: "UTC" });
show("de", "de", { timeStyle: "short", hourCycle: "h24", timeZone: "UTC" });
show("zh", "zh-CN", { timeStyle: "medium", hourCycle: "h24", timeZone: "UTC" });
// hour12 takes precedence over hourCycle
show("hour12 true", "en-US", { hour: "numeric", minute: "2-digit", hour12: true, hourCycle: "h24", timeZone: "UTC" });
show("hour12 false", "en-US", { hour: "numeric", minute: "2-digit", hour12: false, hourCycle: "h24", timeZone: "UTC" });
// the hour part of formatToParts
console.log(JSON.stringify(new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hourCycle: "h24", timeZone: "UTC" }).formatToParts(ts[0])));
// hourCycle is not reported without an hour field
console.log(new Intl.DateTimeFormat("en-US", { year: "numeric", hourCycle: "h24", timeZone: "UTC" }).resolvedOptions().hourCycle);
// -u-hc-… and hour12 / hourCycle: hour12 picks the one of the same 12 / 24 hour family as the extension; dropped from the locale when it differs from the final hour cycle or is invalid
const ext = (loc: string, o: Intl.DateTimeFormatOptions): void => {
  const f = new Intl.DateTimeFormat(loc, o);
  const r = f.resolvedOptions();
  console.log("ext", loc, f.format(ts[0]), r.locale, r.hourCycle, r.hour12);
};
ext("en-US-u-hc-h23", { hourCycle: "h12", hour: "numeric", timeZone: "UTC" });
ext("en-US-u-hc-h23", { hourCycle: "h23", hour: "numeric", timeZone: "UTC" });
ext("en-US-u-hc-h23", { hour12: false, hour: "numeric", timeZone: "UTC" });
ext("en-US-u-hc-h24", { hour12: false, hour: "numeric", timeZone: "UTC" });
ext("en-US-u-hc-h23", { hour12: true, hour: "numeric", timeZone: "UTC" });
ext("en-US-u-hc-h12", { hour12: false, hour: "numeric", timeZone: "UTC" });
ext("en-US-u-hc-h23", { year: "numeric", timeZone: "UTC" });
ext("en-US-u-hc-h11", { hour: "numeric", timeZone: "UTC" });
ext("en-US-u-hc-h11", { hour: "numeric", hour12: true, timeZone: "UTC" });
ext("en-US-u-hc-xx", { hour: "numeric", timeZone: "UTC" });
ext("zh-CN-u-hc-h12", { hour: "numeric", timeZone: "UTC" });
ext("de-u-hc-h12", { timeStyle: "short", timeZone: "UTC" });
ext("en-US-u-hc-h24-nu-latn", { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
ext("en-US-u-nu-latn-hc-h12", { hour: "numeric", hourCycle: "h23", timeZone: "UTC" });
