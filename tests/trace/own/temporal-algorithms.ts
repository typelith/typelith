// (TEMP-1..9): Temporal algorithm and parsing errors that Node 26 disproved. Each line is the Node 26 result.
function t(label: string, f: () => unknown): void {
  try { console.log(label + ":", String(f())); } catch (e) { console.log(label + ":", (e as Error).name); }
}
const jan31 = new Temporal.PlainDate(2024, 1, 31);
// TEMP-1: CalendarDateUntil compares the unconstrained day, so 01-31 -> 02-29 is 29 days, not one month
t("t1 jan31->feb29 month", () => jan31.until("2024-02-29", { largestUnit: "month" }));
t("t1 jan31->mar31 month", () => jan31.until("2024-03-31", { largestUnit: "month" }));
t("t1 jan31->mar30 month", () => jan31.until("2024-03-30", { largestUnit: "month" }));
t("t1 mar31->feb29 month", () => new Temporal.PlainDate(2024, 3, 31).until("2024-02-29", { largestUnit: "month" }));
t("t1 since", () => new Temporal.PlainDate(2024, 2, 29).since("2024-01-31", { largestUnit: "month" }));
t("t1 year", () => new Temporal.PlainDate(2020, 2, 29).until("2021-02-28", { largestUnit: "year" }));
t("t1 pdt", () => new Temporal.PlainDateTime(2024, 1, 31, 12).until("2024-02-29T12:00", { largestUnit: "month" }));
// TEMP-2: month and monthCode that disagree throw before overflow clamps month
t("t2 with 13/M12", () => jan31.with({ month: 13, monthCode: "M12" }));
t("t2 with 2/M03", () => jan31.with({ month: 2, monthCode: "M03" }));
t("t2 with 12/M12", () => jan31.with({ month: 12, monthCode: "M12" }));
t("t2 from 13/M12", () => Temporal.PlainDate.from({ year: 2024, month: 13, monthCode: "M12", day: 1 }));
t("t2 ym with 13/M12", () => new Temporal.PlainYearMonth(2024, 1).with({ month: 13, monthCode: "M12" }));
t("t2 md with", () => new Temporal.PlainMonthDay(1, 31).with({ month: 13, monthCode: "M12" }));
// TEMP-3: PlainTime.with clamps negative fields to 0 under constrain
t("t3 hour -1", () => new Temporal.PlainTime(1).with({ hour: -1 }));
t("t3 minute -5", () => new Temporal.PlainTime(1, 2).with({ minute: -5 }));
t("t3 hour 99", () => new Temporal.PlainTime(1).with({ hour: 99 }));
t("t3 reject -1", () => new Temporal.PlainTime(1).with({ hour: -1 }, { overflow: "reject" }));
t("t3 ms -1", () => new Temporal.PlainTime(1).with({ millisecond: -1 }));
t("t3 pdt hour -1", () => new Temporal.PlainDateTime(2024, 5, 6, 1).with({ hour: -1 }));
t("t3 from -1", () => Temporal.PlainTime.from({ hour: -1 }));
t("t3 date day -1", () => jan31.with({ day: -1 }));
t("t3 date month 0", () => jan31.with({ month: 0 }));
// TEMP-4: the repeated hour of a fall-back transition keeps its offset
const z = Temporal.ZonedDateTime.from("2024-11-03T01:30-05:00[America/New_York]");
t("t4 until +15m", () => z.until(z.add({ minutes: 15 }), { largestUnit: "day" }));
t("t4 until +15m hours", () => z.until(z.add({ minutes: 15 }), { largestUnit: "hour" }));
t("t4 since", () => z.add({ minutes: 15 }).since(z, { largestUnit: "day" }));
t("t4 first occurrence", () => Temporal.ZonedDateTime.from("2024-11-03T01:30-04:00[America/New_York]").until(
  Temporal.ZonedDateTime.from("2024-11-03T01:45-04:00[America/New_York]"), { largestUnit: "day" }));
t("t4 across day", () => z.until(z.add({ hours: 25 }), { largestUnit: "day" }));
// TEMP-5: the same instant in another time zone still needs matching zones for calendar units
t("t5 day", () => z.until(z.withTimeZone("UTC"), { largestUnit: "day" }));
t("t5 hour", () => z.until(z.withTimeZone("UTC"), { largestUnit: "hour" }));
t("t5 default", () => z.until(z.withTimeZone("UTC")));
t("t5 week", () => z.until(z.withTimeZone("UTC"), { largestUnit: "week" }));
t("t5 since day", () => z.since(z.withTimeZone("UTC"), { largestUnit: "day" }));
// TEMP-6: smallestUnit week leaves no days under largestUnit month
t("t6 jan31->mar10", () => jan31.until("2024-03-10", { largestUnit: "month", smallestUnit: "week" }));
t("t6 trunc", () => jan31.until("2024-03-10", { largestUnit: "month", smallestUnit: "week", roundingMode: "trunc" }));
t("t6 ceil", () => jan31.until("2024-03-10", { largestUnit: "month", smallestUnit: "week", roundingMode: "ceil" }));
t("t6 year", () => jan31.until("2025-03-10", { largestUnit: "year", smallestUnit: "week" }));
t("t6 since", () => new Temporal.PlainDate(2024, 3, 10).since("2024-01-31", { largestUnit: "month", smallestUnit: "week" }));
t("t6 week largest", () => jan31.until("2024-03-10", { largestUnit: "week", smallestUnit: "week" }));
// TEMP-7: the extreme legal date needs no probe past the limit
t("t7 until", () => Temporal.PlainDate.from("+275760-09-12").until("+275760-09-13"));
t("t7 month", () => Temporal.PlainDate.from("+275760-09-12").until("+275760-09-13", { largestUnit: "month" }));
t("t7 since", () => Temporal.PlainDate.from("+275760-09-13").since("+275760-09-12", { largestUnit: "year" }));
t("t7 min", () => Temporal.PlainDate.from("-271821-04-19").until("-271821-04-20", { largestUnit: "month" }));
// TEMP-8: relativeTo accepts an upper-case [UTC] zone annotation and checks the offset
const d1 = new Temporal.Duration(0, 0, 0, 1);
t("t8 [UTC] +01:00", () => d1.total({ unit: "hours", relativeTo: "2024-01-01T00:00+01:00[UTC]" }));
t("t8 [UTC] Z", () => d1.total({ unit: "hours", relativeTo: "2024-01-01T00:00Z[UTC]" }));
t("t8 [Universal]", () => d1.total({ unit: "hours", relativeTo: "2024-01-01T00:00+00:00[Universal]" }));
t("t8 [utc]", () => d1.total({ unit: "hours", relativeTo: "2024-01-01T00:00+00:00[utc]" }));
t("t8 [u-ca=iso8601]", () => d1.total({ unit: "hours", relativeTo: "2024-01-01T00:00+01:00[u-ca=iso8601]" }));
t("t8 [America/New_York]", () => new Temporal.Duration(0, 0, 0, 1).total({ unit: "hours", relativeTo: "2024-03-10T00:00-05:00[America/New_York]" }));
t("t8 round [UTC]", () => d1.round({ largestUnit: "hours", relativeTo: "2024-01-01T00:00+01:00[UTC]" }));
// TEMP-9: PlainDate.from validates the time part it drops
t("t9 Tgarbage", () => Temporal.PlainDate.from("2024-01-01Tgarbage"));
t("t9 T25", () => Temporal.PlainDate.from("2024-01-01T25:00"));
t("t9 T10:00", () => Temporal.PlainDate.from("2024-01-01T10:00"));
t("t9 T10:00Z", () => Temporal.PlainDate.from("2024-01-01T10:00Z"));
t("t9 space", () => Temporal.PlainDate.from("2024-01-01 10:00+01:00[Europe/Paris]"));
t("t9 T10:00 junk", () => Temporal.PlainDate.from("2024-01-01T10:00junk"));
t("t9 T", () => Temporal.PlainDate.from("2024-01-01T"));
t("t9 T10:00+99:00", () => Temporal.PlainDate.from("2024-01-01T10:00+99:00"));
t("t9 pdt garbage", () => Temporal.PlainDateTime.from("2024-01-01Tgarbage"));
t("t9 ym", () => Temporal.PlainYearMonth.from("2024-01-01Tgarbage"));
t("t9 md", () => Temporal.PlainMonthDay.from("2024-01-01Tgarbage"));
