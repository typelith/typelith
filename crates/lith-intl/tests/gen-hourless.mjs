// Generates tests/hourless-cases.txt: Node (V8 + ICU) DateTimeFormat output for minute / second fields without an hour.
//   node crates/lith-intl/tests/gen-hourless.mjs > crates/lith-intl/tests/hourless-cases.txt
// First row holds timestamps. Each following row holds locale, options and one parts column per timestamp.
const locales = ["en", "de", "fr", "ja", "ar", "ru", "zh-Hans", "fi", "he", "hi"];
const sets = [
  { minute: "numeric" }, { second: "numeric" }, { minute: "2-digit" }, { second: "2-digit" },
  { minute: "numeric", second: "numeric" }, { minute: "2-digit", second: "2-digit" },
  { minute: "numeric", timeZoneName: "short" }, { second: "numeric", timeZoneName: "short" },
  { minute: "numeric", day: "numeric" }, { second: "numeric", fractionalSecondDigits: 1 },
  { minute: "numeric", second: "numeric", fractionalSecondDigits: 3 },
];
const times = [Date.UTC(2024, 2, 10, 6, 3, 4), Date.UTC(2024, 2, 10, 18, 45, 59), Date.UTC(2024, 2, 10, 0, 0, 0), Date.UTC(2024, 2, 10, 13, 10, 10, 500)];
console.log(times.join("\t"));
for (const l of locales) for (const o of sets) {
  const f = new Intl.DateTimeFormat(l, { timeZone: "UTC", ...o });
  const parts = times.map(t => f.formatToParts(t).map(p => `${p.type}:${p.value}`).join("\u0001"));
  console.log([l, JSON.stringify(o), ...parts].join("\t"));
}
