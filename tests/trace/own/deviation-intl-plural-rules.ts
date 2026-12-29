// @deviation: #1 — Checks casts to literal option types.
const bad: (() => unknown)[] = [
  () => new Intl.PluralRules("en", { type: "x" as "cardinal" }),
];
for (const f of bad) {
  try {
    console.log("ok", f());
  } catch (e) {
    console.log((e as Error).name, (e as Error).message);
  }
}
