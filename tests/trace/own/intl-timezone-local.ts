// timeZone of Intl.DateTimeFormat: UTC, the local zone (TZ), fixed offsets and any IANA zone
// @tz: America/New_York
for (const z of ["UTC", "America/New_York", "+09:00", "Asia/Tokyo", "Europe/Paris"]) {
  try {
    console.log(z, new Intl.DateTimeFormat("en-US", { timeZone: z, timeStyle: "full" }).format(0));
  } catch (e) {
    console.log(z, e instanceof RangeError ? "RangeError" : "other");
  }
}
