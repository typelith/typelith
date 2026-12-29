for (const utc of ["2024-03-10T10:00Z", "2024-11-03T09:00Z"]) {
  const transition = Temporal.Instant.from(utc).epochNanoseconds;
  for (const delta of [-1n, 0n, 1n]) {
    const z = new Temporal.ZonedDateTime(transition + delta, "America/Los_Angeles");
    console.log(z.toString(), z.offset, z.hoursInDay);
  }
}
// Lord Howe shifts by thirty minutes. Check both the fold and the gap.
for (const utc of ["2024-04-06T15:00Z", "2024-10-05T15:30Z"]) {
  const transition = Temporal.Instant.from(utc).epochNanoseconds;
  for (const delta of [-1n, 0n, 1n]) {
    const z = new Temporal.ZonedDateTime(transition + delta, "Australia/Lord_Howe");
    console.log(z.toString(), z.offset, z.hoursInDay);
  }
}
