// Explicit month rounding validates both dates even for an exact year.
const from = new Temporal.PlainYearMonth(1970, 1);
const to = new Temporal.PlainYearMonth(1971, 1);
const options = { roundingIncrement: 100_000_000 };
try { console.log(from.until(to, options).toString()); }
catch (e) { console.log((e as Error).name); }
try { console.log(from.since(to, options).toString()); }
catch (e) { console.log((e as Error).name); }
// Unit month with increment one does not round.
console.log(new Temporal.PlainYearMonth(275760, 8).until("+275760-09").toString());
export {};
