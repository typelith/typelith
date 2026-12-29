function trace(f: () => unknown): void {
  try { console.log(String(f())); } catch (e) { console.log((e as Error).name); }
}
trace(() => Temporal.PlainTime.from("-000000-01-01T00"));
trace(() => Temporal.PlainDateTime.from("2020-01-01T12:34+25"));
trace(() => Temporal.Instant.from("2020-01-01T12+02+03"));
trace(() => Temporal.PlainTime.from("12:3456"));
trace(() => Temporal.PlainTime.from("12:34:56.1234567890"));
trace(() => Temporal.PlainDate.from("−000001-02-28"));
trace(() => Temporal.PlainTime.from("112233"));
trace(() => Temporal.PlainTime.from("202001-01"));
trace(() => Temporal.PlainDate.from("202001-01"));
