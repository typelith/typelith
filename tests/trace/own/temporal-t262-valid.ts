function trace(f: () => unknown): void {
  try { console.log(String(f())); } catch (e) { console.log((e as Error).name); }
}
trace(() => Temporal.Duration.from("PT1.000000001H"));
trace(() => Temporal.Duration.from("-PT2,5M"));
trace(() => Temporal.PlainTime.from("T12:34:60,123+01[UTC]"));
trace(() => Temporal.PlainMonthDay.from("--02-29[foo=bar]"));
trace(() => Temporal.PlainYearMonth.from("202406[UTC]"));
trace(() => Temporal.Instant.from("20240601t123456,123456789z"));
trace(() => Temporal.PlainYearMonth.from("-271821-04-01"));
trace(() => Temporal.PlainYearMonth.from("+275760-09-30"));
trace(() => Temporal.PlainDate.from("2024-02-29").withCalendar("152330-08"));
trace(() => Temporal.Duration.compare("PT1M", "PT0S", { relativeTo: "-271821-04-19" }));
