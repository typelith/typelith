// @deviation: #1 — Checks casts to literal option types.
const bad: (() => unknown)[] = [
  () => new Intl.NumberFormat("en", { style: "bogus" as "decimal" }),
  () => new Intl.NumberFormat("en", { roundingIncrement: 3 as 5 }),
  () => new Intl.NumberFormat("en", { useGrouping: "bogus" as "auto" }),
  () => new Intl.NumberFormat("en", { signDisplay: "sometimes" as "auto" }),
];
for (const f of bad) {
  try {
    console.log("ok", f());
  } catch (e) {
    console.log((e as Error).name, (e as Error).message);
  }
}
