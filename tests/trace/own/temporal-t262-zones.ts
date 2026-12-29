function trace(f: () => unknown): void {
  try { console.log(String(f())); } catch (e) { console.log((e as Error).name); }
}
trace(() => Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO("2000-01-01T23:59:60Z").timeZoneId);
trace(() => Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO("2000-01-01T12+02[-03]").timeZoneId);
trace(() => Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO("2000-01-01T12+0230").timeZoneId);
trace(() => Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO("2000-01-01T12+02:00:00").timeZoneId);
trace(() => new Temporal.ZonedDateTime(0n, "2000-01-01T12Z"));
