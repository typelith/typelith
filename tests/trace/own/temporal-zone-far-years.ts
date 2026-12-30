// The rules of a time zone go on after the year 9999, and a zone without yearly rules keeps its last offset.
for (const zone of ["Asia/Kathmandu", "Europe/London", "America/New_York", "Australia/Sydney", "UTC", "+05:30"]) {
  for (const at of ["9999-12-30T00:00Z", "+010000-01-01T00:00Z", "+100000-01-01T00:00Z", "+100000-07-01T12:30Z", "+275760-07-01T00:00Z", "-100000-07-01T00:00Z"]) {
    const t = Temporal.Instant.from(at).toZonedDateTimeISO(zone);
    console.log(zone, at, t.offset, t.toPlainDateTime().toString(), t.getTimeZoneTransition("next")?.toInstant().toString(),
      t.getTimeZoneTransition("previous")?.toInstant().toString());
  }
}
console.log(new Date(Date.UTC(20000, 6, 1)).toLocaleString("en-US", { timeZone: "America/New_York" }));
