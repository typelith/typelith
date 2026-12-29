// Temporal with(), overflow ("constrain" | "reject"), and object-form from() on all types.
const dur = Temporal.Duration.from({ years: 1, months: 2, days: 3, hours: 4 });
console.log("dur.with:", dur.with({ months: 5, minutes: 30 }).toString());
try { dur.with({}); } catch (e) { console.log("dur.with empty:", e instanceof TypeError); }
try { dur.with({ days: -1 }); } catch (e) { console.log("dur.with mixed:", e instanceof RangeError); }

const pd = new Temporal.PlainDate(2024, 1, 31);
console.log("pd.with month constrain:", pd.with({ month: 2 }).toString());
try { pd.with({ month: 2 }, { overflow: "reject" }); } catch (e) { console.log("pd.with reject:", e instanceof RangeError); }
console.log("pd.with monthCode:", pd.with({ monthCode: "M04", day: 31 }).toString());
try { pd.with({ month: 2, monthCode: "M03" }); } catch (e) { console.log("pd.with mismatch:", e instanceof RangeError); }
try { pd.with({ calendar: "gregory" }); } catch (e) { console.log("pd.with cal:", e instanceof TypeError); }
try { pd.with({}); } catch (e) { console.log("pd.with empty:", e instanceof TypeError); }
console.log("pd.from obj constrain:", Temporal.PlainDate.from({ year: 2023, month: 2, day: 31 }).toString());
try { Temporal.PlainDate.from({ year: 2023, month: 2, day: 31 }, { overflow: "reject" }); } catch (e) { console.log("pd.from reject:", e instanceof RangeError); }
console.log("pd.add constrain:", pd.add({ months: 1 }).toString());
try { pd.add({ months: 1 }, { overflow: "reject" }); } catch (e) { console.log("pd.add reject:", e instanceof RangeError); }
try { pd.add({ months: 1 }, { overflow: "bad" }); } catch (e) { console.log("pd.add bad overflow:", e instanceof RangeError); }

const jp = new Temporal.PlainDate(2024, 3, 1, "japanese");
console.log("jp.with era:", jp.with({ era: "reiwa", eraYear: 7 }).toString(), jp.with({ era: "reiwa", eraYear: 7 }).eraYear);
const heb = Temporal.PlainDate.from({ year: 5784, monthCode: "M05L", day: 15, calendar: "hebrew" });
console.log("heb.from:", heb.toString(), heb.monthCode);
try { heb.add({ years: 1 }, { overflow: "reject" }); } catch (e) { console.log("heb.add reject:", e instanceof RangeError); }

const pt = new Temporal.PlainTime(10, 20, 30);
console.log("pt.with:", pt.with({ hour: 25, minute: 70 }).toString());
try { pt.with({ hour: 25 }, { overflow: "reject" }); } catch (e) { console.log("pt.with reject:", e instanceof RangeError); }
console.log("pt.from obj:", Temporal.PlainTime.from({ hour: 14, second: 9 }).toString());
console.log("pt.from obj constrain:", Temporal.PlainTime.from({ hour: 99, minute: 99 }).toString());
try { Temporal.PlainTime.from({ hour: 24 }, { overflow: "reject" }); } catch (e) { console.log("pt.from reject:", e instanceof RangeError); }
try { Temporal.PlainTime.from({}); } catch (e) { console.log("pt.from empty:", e instanceof TypeError); }

const pdt = new Temporal.PlainDateTime(2024, 1, 31, 12, 30, 0);
console.log("pdt.with:", pdt.with({ month: 2, hour: 9, minute: 45 }).toString());
try { pdt.with({ month: 2 }, { overflow: "reject" }); } catch (e) { console.log("pdt.with reject:", e instanceof RangeError); }
console.log("pdt.from obj:", Temporal.PlainDateTime.from({ year: 2024, month: 2, day: 30, hour: 25 }).toString());
try { Temporal.PlainDateTime.from({ year: 2024, month: 2, day: 30 }, { overflow: "reject" }); } catch (e) { console.log("pdt.from reject:", e instanceof RangeError); }
try { pdt.add({ months: 1 }, { overflow: "reject" }); } catch (e) { console.log("pdt.add reject:", e instanceof RangeError); }

const ym = new Temporal.PlainYearMonth(2024, 2);
console.log("ym.with:", ym.with({ month: 15 }).toString(), ym.with({ year: 2026 }).toString());
try { ym.with({ month: 13 }, { overflow: "reject" }); } catch (e) { console.log("ym.with reject:", e instanceof RangeError); }
console.log("ym.from obj:", Temporal.PlainYearMonth.from({ year: 2024, monthCode: "M11" }).toString());

const md = new Temporal.PlainMonthDay(2, 29);
console.log("md.with:", md.with({ month: 4 }).toString(), md.with({ month: 4, day: 31 }).toString());
try { md.with({ month: 4, day: 31 }, { overflow: "reject" }); } catch (e) { console.log("md.with reject:", e instanceof RangeError); }
console.log("md.from obj:", Temporal.PlainMonthDay.from({ monthCode: "M02", day: 29 }).toString(), Temporal.PlainMonthDay.from({ month: 2, day: 29 }).toString());
try { Temporal.PlainMonthDay.from({ year: 2023, month: 2, day: 29 }, { overflow: "reject" }); } catch (e) { console.log("md.from reject:", e instanceof RangeError); }

const zdt = Temporal.ZonedDateTime.from("2024-11-03T01:30:00-04:00[America/New_York]");
console.log("zdt.with prefer:", zdt.with({ minute: 45 }).toString());
console.log("zdt.with hour 2:", zdt.with({ hour: 2 }).toString());
console.log("zdt.with explicit offset:", zdt.with({ hour: 1, offset: "-05:00" }).toString());
try { zdt.with({ hour: 2 }, { offset: "reject" }); } catch (e) { console.log("zdt.with offset reject:", e instanceof RangeError); }
try { zdt.with({ timeZone: "UTC" }); } catch (e) { console.log("zdt.with tz:", e instanceof TypeError); }
