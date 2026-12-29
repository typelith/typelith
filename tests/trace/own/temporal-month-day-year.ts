// A PlainMonthDay keeps the reference year it was made with.
const m = new Temporal.PlainMonthDay(3, 15, "iso8601", 2000);
const show = (d: Temporal.PlainMonthDay): string => d.toString({ calendarName: "always" });
console.log(m.equals(m), show(m), show(Temporal.PlainMonthDay.from(m)), Temporal.PlainMonthDay.from(m) !== m);
console.log(m.equals(new Temporal.PlainMonthDay(3, 15)), m.equals("03-15"), new Temporal.PlainMonthDay(3, 15).equals("03-15"));
const leap = new Temporal.PlainMonthDay(2, 29, "iso8601", 2004);
console.log(leap.equals(leap), show(Temporal.PlainMonthDay.from(leap)), show(Temporal.PlainMonthDay.from({ month: 3, day: 15, year: 2001 })));
