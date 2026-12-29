// Intl differential: year "2-digit" pads a 1-digit year with the numbering system's own zero (Arabic-Indic, Devanagari,
// Bengali), not an ASCII "0". Only the year part is compared: the era text and the separators ICU4X writes around a year below
// 1000 are a different question. Expectations are Node 26's output.
const years = [5, 9, 99, 2005];
for (const loc of ["ar-EG", "en-u-nu-arab", "de-u-nu-deva", "en-u-nu-beng", "en"]) {
  for (const o of [{ year: "2-digit" }, { year: "2-digit", month: "numeric", day: "numeric" }] as Intl.DateTimeFormatOptions[]) {
    const f = new Intl.DateTimeFormat(loc, { ...o, timeZone: "UTC" });
    const ys = years.map((y) => { const d = new Date(0); d.setUTCFullYear(y, 5, 9); return f.formatToParts(d).find((p) => p.type === "year")?.value; });
    console.log(loc, JSON.stringify(o), ys.join(" | "));
  }
}
