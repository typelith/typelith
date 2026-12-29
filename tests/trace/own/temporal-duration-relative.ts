// Temporal Duration relativeTo in round(), total(), and compare(), plus largestUnit in round().
const d1 = Temporal.Duration.from({ years: 1, months: 2, days: 40 });
console.log("round days rel PlainDate:", d1.round({ largestUnit: "day", relativeTo: "2024-01-01" }).toString());
console.log("round years rel PlainDate:", Temporal.Duration.from({ days: 400 }).round({ largestUnit: "year", relativeTo: "2024-01-01" }).toString());
console.log("round weeks rel PlainDate:", Temporal.Duration.from({ days: 40 }).round({ largestUnit: "week", relativeTo: Temporal.PlainDate.from("2024-01-01") }).toString());
console.log("round largestUnit hour:", Temporal.Duration.from("P1DT2H").round({ largestUnit: "hour" }).toString());
console.log("round largestUnit day:", Temporal.Duration.from("PT30H").round({ largestUnit: "day" }).toString());
console.log("round smallest+largest:", Temporal.Duration.from("PT1H45M").round({ largestUnit: "hour", smallestUnit: "hour", roundingMode: "halfExpand" }).toString());
console.log("round hours rel ZDT spring:", Temporal.Duration.from({ days: 1 }).round({ largestUnit: "hour", relativeTo: "2024-03-10T00:00-05:00[America/New_York]" }).toString());
console.log("round hours rel ZDT fall:", Temporal.Duration.from({ days: 1 }).round({ largestUnit: "hour", relativeTo: "2024-11-03T00:00-04:00[America/New_York]" }).toString());
console.log("round obj rel ZDT:", Temporal.Duration.from({ days: 1 }).round({ largestUnit: "hour", relativeTo: { timeZone: "America/New_York", year: 2024, month: 3, day: 10 } }).toString());

console.log("total years leap:", Temporal.Duration.from({ days: 366 }).total({ unit: "year", relativeTo: "2024-01-01" }));
console.log("total years common:", Temporal.Duration.from({ days: 365 }).total({ unit: "year", relativeTo: "2023-01-01" }));
console.log("total months:", Temporal.Duration.from({ years: 1, days: 15 }).total({ unit: "month", relativeTo: "2024-01-01" }));
console.log("total days spring:", Temporal.Duration.from({ hours: 23 }).total({ unit: "day", relativeTo: "2024-03-10T00:00-05:00[America/New_York]" }));
console.log("total days fall:", Temporal.Duration.from({ hours: 25 }).total({ unit: "day", relativeTo: "2024-11-03T00:00-04:00[America/New_York]" }));
console.log("total hours spring:", Temporal.Duration.from({ days: 1 }).total({ unit: "hour", relativeTo: "2024-03-10T00:00-05:00[America/New_York]" }));

console.log("compare Jan:", Temporal.Duration.compare("P1M", "P30D", { relativeTo: "2024-01-01" }));
console.log("compare Feb:", Temporal.Duration.compare("P1M", "P30D", { relativeTo: "2024-02-01" }));
console.log("compare DST spring:", Temporal.Duration.compare("P1D", "PT24H", { relativeTo: "2024-03-10T00:00-05:00[America/New_York]" }));
console.log("compare DST fall:", Temporal.Duration.compare("P1D", "PT24H", { relativeTo: "2024-11-03T00:00-04:00[America/New_York]" }));

try { Temporal.Duration.from("P1M").total("days"); } catch (e) { console.log("no rel total:", e instanceof RangeError); }
try { Temporal.Duration.from("P1M").round("days"); } catch (e) { console.log("no rel round:", e instanceof RangeError); }
try { Temporal.Duration.from("PT1H").round({}); } catch (e) { console.log("empty round:", e instanceof RangeError); }
