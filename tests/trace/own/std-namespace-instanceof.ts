// `instanceof` against namespace-qualified std classes (Temporal.*, Intl.*) and such a class used as a value.
const inst = Temporal.Instant.from("2024-02-29T12:34:56.789Z");
const pd = new Temporal.PlainDate(2024, 2, 29);
const dtf = new Intl.DateTimeFormat("en-US", { timeZone: "UTC" });
const nf = new Intl.NumberFormat("en-US");

console.log("instant:", inst instanceof Temporal.Instant, inst instanceof Temporal.PlainDate);
console.log("plainDate:", pd instanceof Temporal.PlainDate, pd instanceof Temporal.Instant);
console.log("dtf:", dtf instanceof Intl.DateTimeFormat, dtf instanceof Intl.NumberFormat);
console.log("nf:", nf instanceof Intl.NumberFormat, nf instanceof Intl.DateTimeFormat);

const values: unknown[] = [inst, pd, dtf, nf, new Date(0), "str", 1, null, undefined, {}];
const names: string[] = [];
for (const v of values) {
  names.push(
    v instanceof Temporal.Instant ? "Instant"
      : v instanceof Temporal.PlainDate ? "PlainDate"
      : v instanceof Intl.DateTimeFormat ? "DateTimeFormat"
      : v instanceof Intl.NumberFormat ? "NumberFormat"
      : "other",
  );
}
console.log("classify:", names.join(","));

// the namespace class as a value: aliased, constructed through the alias, and compared against at run time
const NF = Intl.NumberFormat;
const nf2 = new NF("en-US");
console.log("alias new:", nf2.format(1234.5), nf2 instanceof Intl.NumberFormat);
const I = Temporal.Instant;
console.log("alias static:", I.from("1970-01-01T00:00:01Z").epochMilliseconds);
function isOf(x: unknown, k: typeof Temporal.PlainDate): boolean {
  return x instanceof k;
}
console.log("runtime class value:", isOf(pd, Temporal.PlainDate), isOf(inst, Temporal.PlainDate));
