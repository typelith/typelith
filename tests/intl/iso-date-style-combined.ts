// The same ISO date pattern must survive composition with the locale's time.
for (const locale of ["en-US", "en-US-u-ca-iso8601-nu-arab", "de-DE"]) {
  for (const calendar of ["gregory", "iso8601"]) {
    const f = new Intl.DateTimeFormat(locale, { calendar, dateStyle: "long", timeStyle: "short", timeZone: "UTC" });
    const opts = f.resolvedOptions();
    console.log(opts.locale, opts.calendar, opts.numberingSystem, opts.hourCycle, f.format(0));
    for (const p of f.formatToParts(0)) console.log(p.type, JSON.stringify(p.value));
  }
}

for (const locale of ["en-US", "de-DE", "en-US-u-nu-arab"]) {
  for (const dateStyle of ["short", "medium", "long", "full"] as const) {
    const pure = new Intl.DateTimeFormat(locale, { calendar: "iso8601", dateStyle, timeZone: "UTC" });
    const both = new Intl.DateTimeFormat(locale, { calendar: "iso8601", dateStyle, timeStyle: "short", timeZone: "UTC" });
    for (const ms of [-62167219200000, 1710083045123]) console.log(pure.format(ms), both.format(ms));
  }
}
