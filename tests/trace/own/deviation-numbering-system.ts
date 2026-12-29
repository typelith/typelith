// @deviation: #43 — There are no digits for these numbering systems, so the option and the extension are
// ignored, and resolvedOptions says so (V8 has the digits).
const at = new Date(Date.UTC(2026, 11, 24));
for (const numberingSystem of ["java", "fullwide", "mathbold"]) {
  const date = new Intl.DateTimeFormat("en", { numberingSystem, dateStyle: "short", timeZone: "UTC" });
  const relative = new Intl.RelativeTimeFormat("en-u-nu-" + numberingSystem);
  console.log(date.resolvedOptions().numberingSystem, date.format(at), relative.resolvedOptions().numberingSystem, relative.resolvedOptions().locale, relative.format(-12, "day"));
}
