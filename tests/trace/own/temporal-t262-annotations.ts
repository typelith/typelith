function trace(f: () => unknown): void {
  try { console.log(String(f())); } catch (e) { console.log((e as Error).name); }
}
trace(() => Temporal.PlainDate.from("2020-01-01[U-ca=iso8601]"));
trace(() => Temporal.Instant.from("2020-01-01T00Z[!foo=bar]"));
trace(() => Temporal.PlainDate.from("2020-01-01[u-ca=iso8601][!u-ca=iso8601]"));
trace(() => Temporal.PlainDate.from("2020-01-01[!UTC][foo=bar][u-ca=iso8601][u-ca=gregory]"));
trace(() => Temporal.PlainTime.from("12[UTC][UTC]"));
