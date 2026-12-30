// The option era chooses the width of its name.
const dates = [Date.UTC(2024, 2, 5), Date.UTC(-43, 2, 5)];
for (const era of ["long", "short", "narrow"] as const) {
  for (const options of [{ year: "numeric" }, { year: "numeric", month: "long", day: "numeric" }, {}] as Intl.DateTimeFormatOptions[]) {
    const format = new Intl.DateTimeFormat("en-US", { ...options, era, timeZone: "UTC" });
    console.log(era, dates.map(d => format.format(d)).join(" | "), format.resolvedOptions().era);
  }
}
const parts = new Intl.DateTimeFormat("en-US", { year: "numeric", era: "long", timeZone: "UTC" }).formatToParts(dates[0]);
console.log(parts.map(p => p.type + "=" + p.value).join());
