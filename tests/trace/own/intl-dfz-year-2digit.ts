// Intl differential (dfz): year "2-digit" is the last two digits of the year, and dateStyle "short" keeps its yy pattern for every year
// (ICU4X alone prints the full year outside its two-digit window). Expectations are Node 26's output.
const times = [Date.UTC(1902, 5, 9, 12), Date.UTC(1969, 11, 31, 23, 59), Date.UTC(1999, 0, 2, 3, 4, 5), Date.UTC(2000, 0, 1), Date.UTC(2038, 7, 22, 19, 48), Date.UTC(2066, 5, 9), Date.UTC(2127, 6, 4, 14)];
// Only the year digits are under test: shapes whose month / day / hour padding or separators differ between ICU4X and ICU4C (de / ja numeric
// month, ko separators, month short, hour with 2-digit minute, see dev-intl-datetime-data) are left out.
const bags: Intl.DateTimeFormatOptions[] = [
  { year: "2-digit", month: "numeric", day: "numeric" }, { year: "2-digit", month: "2-digit", day: "2-digit" }, { dateStyle: "short" }, { dateStyle: "short", timeStyle: "short" },
];
for (const loc of ["en", "de", "fr", "ja", "zh-Hans", "ru", "es"]) {
  for (const o of bags) {
    if (o.month === "numeric" && (loc === "de" || loc === "ja")) continue;
    if (o.timeStyle !== undefined && loc === "es") continue; // es pads the short-time hour (24-hour field width, same note)
    const f = new Intl.DateTimeFormat(loc, { ...o, timeZone: "UTC" });
    console.log(loc, JSON.stringify(o), times.map((t) => f.format(t)).join(" | "));
  }
}
const parts = new Intl.DateTimeFormat("en", { year: "2-digit", month: "numeric", day: "numeric", timeZone: "UTC" }).formatToParts(Date.UTC(2066, 5, 9));
console.log(JSON.stringify(parts));
