// Temporal until()/since() options (largestUnit, smallestUnit, roundingIncrement, roundingMode) on all types.
const i1 = Temporal.Instant.from("2024-01-01T00:00:00Z");
const i2 = Temporal.Instant.from("2024-01-01T01:02:03.5Z");
console.log("inst largest hour:", i1.until(i2, { largestUnit: "hour" }).toString());
console.log("inst smallest min:", i1.until(i2, { smallestUnit: "minute", roundingMode: "halfExpand" }).toString());
console.log("inst inc 15m:", i1.until(i2, { smallestUnit: "minute", roundingIncrement: 15, roundingMode: "ceil" }).toString());
for (const m of ["ceil", "floor", "trunc", "expand", "halfCeil", "halfFloor", "halfExpand", "halfTrunc", "halfEven"]) {
  const a = Temporal.Instant.from("2024-01-01T00:00:00Z");
  const b = Temporal.Instant.from("2024-01-01T00:00:01.5Z");
  console.log("inst", m, a.until(b, { smallestUnit: "second", roundingMode: m }).toString(),
    b.since(a, { smallestUnit: "second", roundingMode: m }).toString(),
    b.until(a, { smallestUnit: "second", roundingMode: m }).toString(),
    a.since(b, { smallestUnit: "second", roundingMode: m }).toString());
}
try { i1.until(i2, { largestUnit: "day" }); } catch (e) { console.log("inst day err:", e instanceof RangeError); }

const d1 = Temporal.PlainDate.from("2024-01-31");
const d2 = Temporal.PlainDate.from("2024-03-30");
console.log("pd until month:", d1.until(d2, { largestUnit: "month" }).toString());
console.log("pd since month:", d2.since(d1, { largestUnit: "month" }).toString());
console.log("pd until year:", Temporal.PlainDate.from("2022-01-15").until("2024-07-20", { largestUnit: "year" }).toString());
console.log("pd until week:", Temporal.PlainDate.from("2024-01-01").until("2024-01-25", { largestUnit: "week" }).toString());
console.log("pd round month:", Temporal.PlainDate.from("2024-01-01").until("2024-03-20", { largestUnit: "year", smallestUnit: "month", roundingMode: "halfExpand" }).toString());
console.log("pd round year:", Temporal.PlainDate.from("2024-01-01").until("2024-07-02", { smallestUnit: "year", roundingMode: "halfExpand" }).toString());
console.log("pd round 10d:", Temporal.PlainDate.from("2024-01-01").until("2024-01-26", { smallestUnit: "day", roundingIncrement: 10, roundingMode: "halfExpand" }).toString());

const t1 = Temporal.PlainTime.from("08:15:30.5");
const t2 = Temporal.PlainTime.from("11:45:00");
console.log("pt until min:", t1.until(t2, { largestUnit: "minute" }).toString());
console.log("pt until round 15m:", t1.until(t2, { smallestUnit: "minute", roundingIncrement: 15, roundingMode: "halfExpand" }).toString());
console.log("pt since round sec:", t2.since(t1, { smallestUnit: "second", roundingMode: "ceil" }).toString());

const dt1 = Temporal.PlainDateTime.from("2024-01-31T10:00:00");
const dt2 = Temporal.PlainDateTime.from("2024-03-30T08:30:00");
console.log("pdt until month:", dt1.until(dt2, { largestUnit: "month" }).toString());
console.log("pdt until hour:", dt1.until(dt2, { largestUnit: "hour" }).toString());
console.log("pdt until round day:", Temporal.PlainDateTime.from("2024-01-01T00:00:00").until("2024-01-01T23:59:59.9", { smallestUnit: "second", roundingMode: "ceil" }).toString());
console.log("pdt since round day:", Temporal.PlainDateTime.from("2024-01-02T06:00:00").since("2024-01-01T12:00:00", { smallestUnit: "day", roundingMode: "halfExpand" }).toString());

const ym1 = Temporal.PlainYearMonth.from("2022-03");
const ym2 = Temporal.PlainYearMonth.from("2024-08");
console.log("ym until default:", ym1.until(ym2).toString());
console.log("ym until month:", ym1.until(ym2, { largestUnit: "month" }).toString());
console.log("ym since default:", ym2.since(ym1).toString());
console.log("ym until round year:", ym1.until(ym2, { smallestUnit: "year", roundingMode: "halfExpand" }).toString());
try { ym1.until(ym2, { smallestUnit: "day" }); } catch (e) { console.log("ym day err:", e instanceof RangeError); }

const z1 = Temporal.ZonedDateTime.from("2024-03-10T00:00:00-05:00[America/New_York]");
const z2 = Temporal.ZonedDateTime.from("2024-03-11T00:00:00-04:00[America/New_York]");
console.log("zdt until default:", z1.until(z2).toString());
console.log("zdt until day:", z1.until(z2, { largestUnit: "day" }).toString());
console.log("zdt until round day:", z1.until("2024-03-10T12:30:00-04:00[America/New_York]", { smallestUnit: "day", roundingMode: "halfExpand" }).toString());
console.log("zdt since day:", z2.since(z1, { largestUnit: "day" }).toString());
