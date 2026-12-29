// Minute / second without an hour. Alone they are not padded ("3", "4", also for "2-digit"); a minute next to a second and
// a second next to a minute are two digits ("03:04"); with an hour nothing changes ("6:03 AM"). Expected output is V8 (Node 26). Zone names are left
// out: CLDR 49 (ICU4X) and CLDR 48 (V8) spell some short zone names differently (fr "TU" for UTC, ar).
const t = Date.UTC(2024, 2, 10, 6, 3, 4);
const t2 = Date.UTC(2024, 2, 10, 18, 45, 59, 500);
const sets: Intl.DateTimeFormatOptions[] = [
  { minute: "numeric" }, { minute: "2-digit" }, { second: "numeric" }, { second: "2-digit" },
  { minute: "numeric", second: "numeric" }, { minute: "2-digit", second: "2-digit" },
  { hour: "numeric", minute: "numeric" }, { hour: "numeric", minute: "numeric", second: "numeric" },
  { second: "numeric", fractionalSecondDigits: 1 }, { minute: "numeric", second: "numeric", fractionalSecondDigits: 3 },
  { minute: "numeric", day: "numeric" },
];
for (const loc of ["en", "de", "ja", "ar", "ru", "zh-Hans"]) {
  for (const o of sets) {
    const f = new Intl.DateTimeFormat(loc, { timeZone: "UTC", ...o });
    console.log(loc, JSON.stringify(o), JSON.stringify(f.format(t)), JSON.stringify(f.format(t2)));
  }
}
const p = new Intl.DateTimeFormat("en", { timeZone: "UTC", minute: "numeric" }).formatToParts(61000);
console.log(JSON.stringify(p));
console.log(new Intl.DateTimeFormat("en", { timeZone: "UTC", minute: "numeric" }).format(61000));
