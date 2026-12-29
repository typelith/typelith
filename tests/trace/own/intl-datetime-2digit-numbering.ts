// 2-digit month / day / hour / minute / second (and the minute / second V8 always writes as two digits) pad with the
// numbering system's zero, never with an ASCII "0": ar-EG and -u-nu-arab / arabext / beng / deva / hanidec / mymr / thai. Values that
// are already two digits are not padded again; h24 midnight is "24" in the local digits (hanidec "二四": not zero + 2, zero + 4). Only the
// configured lith.locales, Gregorian calendar. Expectations are Node 26's output.
const dates = [Date.UTC(2005, 2, 4, 3, 6, 7), Date.UTC(2019, 11, 25, 13, 45, 59), Date.UTC(2001, 0, 1, 0, 9, 0)];
const locales = ["ar-EG", "ar-u-nu-arab", "en-u-nu-arab", "en-u-nu-arabext", "en-u-nu-beng", "de-u-nu-deva", "en-u-nu-deva",
  "ja-u-nu-hanidec", "en-u-nu-hanidec", "en-u-nu-mymr", "en-u-nu-thai", "ar", "en"];
const options: Intl.DateTimeFormatOptions[] = [
  { month: "2-digit", day: "2-digit" },
  { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" },
  { hour: "2-digit", minute: "2-digit", hour12: true },
  { year: "2-digit", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" },
  { hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" },
  { hour: "2-digit", minute: "2-digit", hourCycle: "h24" },
  { year: "numeric", month: "2-digit" },
];
for (const loc of locales) {
  for (const o of options) {
    const f = new Intl.DateTimeFormat(loc, { timeZone: "UTC", ...o });
    const out: string[] = [];
    for (const d of dates) out.push(f.format(d), f.formatToParts(d).filter((p) => p.type !== "literal").map((p) => `${p.type}=${p.value}`).join(","));
    console.log(loc, JSON.stringify(o), JSON.stringify(out));
  }
}
