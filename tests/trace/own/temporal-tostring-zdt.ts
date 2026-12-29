// Temporal toString(options) on all types + ZonedDateTime from(offset/object), round, withPlainTime, getTimeZoneTransition.
const dur = Temporal.Duration.from("PT1H2M3.456789123S");
console.log("dur fsd0:", dur.toString({ fractionalSecondDigits: 0 }));
console.log("dur fsd2:", dur.toString({ fractionalSecondDigits: 2 }));
console.log("dur fsd2 halfExpand:", dur.toString({ fractionalSecondDigits: 2, roundingMode: "halfExpand" }));
console.log("dur ms:", dur.toString({ smallestUnit: "millisecond" }));
console.log("dur blank fsd3:", new Temporal.Duration().toString({ fractionalSecondDigits: 3 }));
console.log("dur 1D sec:", Temporal.Duration.from("P1D").toString({ smallestUnit: "second" }));
console.log("dur 59.9s ceil:", Temporal.Duration.from("PT59.9S").toString({ smallestUnit: "second", roundingMode: "ceil" }));
console.log("dur 1M59.9s ceil:", Temporal.Duration.from("PT1M59.9S").toString({ smallestUnit: "second", roundingMode: "ceil" }));

const inst = Temporal.Instant.from("2024-02-29T12:34:56.789123456Z");
console.log("inst min:", inst.toString({ smallestUnit: "minute" }));
console.log("inst sec ceil:", inst.toString({ smallestUnit: "second", roundingMode: "ceil" }));
console.log("inst fsd3:", inst.toString({ fractionalSecondDigits: 3 }));
console.log("inst tz NY:", inst.toString({ timeZone: "America/New_York" }));
console.log("inst tz +05:30:", inst.toString({ timeZone: "+05:30", smallestUnit: "second" }));

const pd = new Temporal.PlainDate(2024, 2, 29);
const pdG = new Temporal.PlainDate(2024, 2, 29, "gregory");
const ym = new Temporal.PlainYearMonth(2024, 2);
const ymG = new Temporal.PlainYearMonth(2024, 2, "gregory");
const md = new Temporal.PlainMonthDay(2, 29);
const mdG = new Temporal.PlainMonthDay(2, 29, "gregory");
for (const calendarName of ["auto", "always", "never", "critical"]) {
  console.log("cal", calendarName, pd.toString({ calendarName }), pdG.toString({ calendarName }),
    ym.toString({ calendarName }), ymG.toString({ calendarName }),
    md.toString({ calendarName }), mdG.toString({ calendarName }));
}

const pt = new Temporal.PlainTime(12, 34, 56, 789, 123, 456);
console.log("pt min:", pt.toString({ smallestUnit: "minute" }), "fsd2:", pt.toString({ fractionalSecondDigits: 2, roundingMode: "halfExpand" }));
const pdt = new Temporal.PlainDateTime(2024, 2, 29, 23, 59, 59, 900);
console.log("pdt ceil:", pdt.toString({ smallestUnit: "second", roundingMode: "ceil", calendarName: "always" }));

const z = Temporal.ZonedDateTime.from("2024-03-10T03:30:45.678-04:00[America/New_York]");
console.log("z opts1:", z.toString({ timeZoneName: "never", offset: "auto", smallestUnit: "second" }));
console.log("z opts2:", z.toString({ timeZoneName: "critical", offset: "never", calendarName: "critical", smallestUnit: "minute" }));

for (const offset of ["reject", "prefer", "use", "ignore"]) {
  try {
    console.log("z.from badOff", offset, Temporal.ZonedDateTime.from("2024-03-10T03:30-05:00[America/New_York]", { offset }).toString());
  } catch (e) { console.log("z.from badOff", offset, e instanceof RangeError); }
}
console.log("z.from obj:", Temporal.ZonedDateTime.from({ timeZone: "America/New_York", year: 2024, month: 3, day: 10, hour: 3, minute: 30 }).toString());

console.log("z.round spring 11:30 day:", Temporal.ZonedDateTime.from("2024-03-10T11:30:00-04:00[America/New_York]").round("day").toString());
console.log("z.round spring 12:30 day:", Temporal.ZonedDateTime.from("2024-03-10T12:30:00-04:00[America/New_York]").round("day").toString());
console.log("z.round fall 11:29 day:", Temporal.ZonedDateTime.from("2024-11-03T11:29:00-05:00[America/New_York]").round("day").toString());
console.log("z.round fall 11:30 day:", Temporal.ZonedDateTime.from("2024-11-03T11:30:00-05:00[America/New_York]").round("day").toString());
console.log("z.round fall 01:20-04 hr:", Temporal.ZonedDateTime.from("2024-11-03T01:20:00-04:00[America/New_York]").round("hour").toString());
console.log("z.round fall 01:40-04 hr:", Temporal.ZonedDateTime.from("2024-11-03T01:40:00-04:00[America/New_York]").round("hour").toString());
console.log("z.round fall 01:20-05 hr:", Temporal.ZonedDateTime.from("2024-11-03T01:20:00-05:00[America/New_York]").round("hour").toString());
console.log("z.round spring 01:40 hr:", Temporal.ZonedDateTime.from("2024-03-10T01:40:00-05:00[America/New_York]").round("hour").toString());

console.log("z.withPlainTime():", z.withPlainTime().toString());
console.log("z.withPlainTime str:", z.withPlainTime("18:45:10").toString());
console.log("z.withPlainTime obj:", z.withPlainTime({ hour: 9, minute: 5 }).toString());

const spring = Temporal.ZonedDateTime.from("2024-03-10T12:00:00-04:00[America/New_York]");
console.log("tr next:", spring.getTimeZoneTransition("next")?.toString());
console.log("tr prev:", spring.getTimeZoneTransition("previous")?.toString());
console.log("tr prev obj:", spring.getTimeZoneTransition({ direction: "previous" })?.toString());
const exact = Temporal.ZonedDateTime.from("2024-03-10T03:00:00-04:00[America/New_York]");
console.log("tr exact next:", exact.getTimeZoneTransition("next")?.toString());
console.log("tr exact prev:", exact.getTimeZoneTransition("previous")?.toString());
console.log("tr utc:", Temporal.ZonedDateTime.from("2024-01-01T00:00Z[UTC]").getTimeZoneTransition("next"));
console.log("tr fixed:", Temporal.ZonedDateTime.from("2024-01-01T00:00+05:30[+05:30]").getTimeZoneTransition("next"));
try { spring.getTimeZoneTransition("sideways"); } catch (e) { console.log("tr bad dir:", e instanceof RangeError); }

// An offset with seconds (local mean time) is written to the minute, and read back from that.
const lmt = Temporal.ZonedDateTime.from("1900-01-01T00:00[Asia/Shanghai]");
console.log(lmt.toString(), lmt.offset);
console.log(Temporal.ZonedDateTime.from("1900-01-01T00:00:00+08:06[Asia/Shanghai]").epochNanoseconds === lmt.epochNanoseconds);
console.log(Temporal.Instant.from("1900-01-01T00:00Z").toString({ timeZone: "Asia/Shanghai" }));
// no field of a Duration is -0
const since = Temporal.PlainDate.from("2024-03-01").since("2024-01-01");
console.log(since.years, since.days, Temporal.Duration.from("-PT1H").years);
// rounding a Duration's seconds carries up to its days
for (const text of ["P1DT59.9999999S", "P1DT23H59M59.9S"]) {
  console.log(Temporal.Duration.from(text).toString({ fractionalSecondDigits: 0, roundingMode: "halfExpand" }));
}
// PlainDate.from keeps the calendar of a PlainDateTime (the declared types need the cast here)
const hebrew = Temporal.PlainDateTime.from("2024-10-03T00:00[u-ca=hebrew]");
console.log(Temporal.PlainDate.from(hebrew as unknown as Temporal.PlainDateLike).toString());
