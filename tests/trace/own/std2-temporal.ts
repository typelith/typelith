const date = new Temporal.PlainDate(2024, 2, 29);
console.log(date.toString(), date.dayOfWeek, date.dayOfYear, date.daysInMonth, date.inLeapYear);
console.log(date.add({ years: 1 }).toString(), date.subtract({ days: 60 }).toString());
const time = new Temporal.PlainTime(23, 59, 59, 999, 999, 999);
console.log(date.toPlainDateTime(time).add({ nanoseconds: 1 }).toString());
const instant = Temporal.Instant.fromEpochNanoseconds(-1n);
console.log(instant.epochMilliseconds, instant.toString(), instant.add({ nanoseconds: 1 }).toString());
console.log(Temporal.Instant.from("2024-02-29T12:34:56.123456789+08:00").toString());
console.log(Temporal.Duration.from("P1DT2H3M4.005S").toString());
console.log(new Temporal.PlainYearMonth(2024, 2).toString(), new Temporal.PlainMonthDay(2, 29).toString());
try { new Temporal.PlainDate(2023, 2, 29); } catch (e) { console.log(e instanceof RangeError); }
