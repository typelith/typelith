// @deviation: #1 — Checks casts to literal option types.
const bad: (() => unknown)[] = [
  () => new Intl.Collator("en", { sensitivity: "loose" as "base" }),
  () => new Intl.Collator("en", { usage: "filter" as "sort" }),
];
for (const f of bad) {
  try {
    console.log("ok", f());
  } catch (e) {
    console.log((e as Error).name, (e as Error).message);
  }
}
