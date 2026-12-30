// Duration.total() is the exact ratio, rounded once.
const zoned = "2024-03-09T02:30[America/New_York]";
console.log(Temporal.Duration.from({ days: 1, hours: 8, minutes: 30 }).total({ unit: "day", relativeTo: zoned }));
const units = ["year", "month", "week", "day", "hour", "minute", "second", "millisecond", "microsecond"] as const;
for (const d of ["P1Y5M3DT7H11M13.123456789S", "-P40DT1H0.000000001S", "PT0.000000003S", "P1000DT23H59M59.999999999S", "-PT100000H0.7S"]) {
  const duration = Temporal.Duration.from(d);
  for (const unit of units) console.log(d, unit, duration.total({ unit, relativeTo: "2024-01-31" }), duration.total({ unit, relativeTo: zoned }));
}
console.log(Temporal.Duration.from({ hours: 1, nanoseconds: 1 }).total("hour"), Temporal.Duration.from("PT9007199254740991.999999999S").total("millisecond"));
