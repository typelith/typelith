// @deviation: #41 — dayPeriod has no effect, and resolvedOptions does not claim it (V8: "1 in the afternoon").
const at = new Date(Date.UTC(2026, 11, 24, 13, 5));
for (const dayPeriod of ["narrow", "short", "long"] as const) {
  const format = new Intl.DateTimeFormat("en", { hour: "numeric", dayPeriod, timeZone: "UTC" });
  console.log(format.format(at).replace("\u202f", " "), "dayPeriod" in (format.resolvedOptions() as object), format.resolvedOptions().hour);
}
