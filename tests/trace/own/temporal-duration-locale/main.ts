// Temporal.Duration.prototype.toLocaleString speaks the language it is asked for.
const durations = ["PT0S", "P1Y2M3W4DT5H6M7.008009010S", "-P1DT2H", "P2D", "PT1H", "-PT5M3S", "PT0.5S", "P1DT9S", "PT1234H", "PT59.999999999S"];
for (const locale of ["en", "zh", "de", "ja", "fr"]) {
  for (const style of ["short", "long", "narrow", "digital"]) {
    console.log(locale, style, durations.map((d) => JSON.stringify(Temporal.Duration.from(d).toLocaleString(locale, { style }))).join(" | "));
  }
}
const day = Temporal.Duration.from("P1D");
const tags = ["en"];
if (day.toLocaleString(tags, { get style() { tags[0] = "!"; return "long"; } }) !== "1 day") throw new Error("locale read after style");
console.log(day.toLocaleString(["zh", "en"]), day.toLocaleString("en"), day.toLocaleString("en", {}));
for (const f of [() => day.toLocaleString("not_a_tag"), () => day.toLocaleString("en", { style: "x" })]) {
  try { console.log(f()); }
  catch (e) { console.log((e as Error).name); }
}
