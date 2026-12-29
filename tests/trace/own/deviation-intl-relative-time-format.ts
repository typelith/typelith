// @deviation: #1 — Checks casts to literal option types.
const bad: (() => unknown)[] = [
  () => new Intl.RelativeTimeFormat("en").format(1, "fortnight" as "day"),
  () => new Intl.RelativeTimeFormat("en", { style: "tiny" as "long" }),
  () => new Intl.RelativeTimeFormat("en", { numeric: "never" as "auto" }),
];
for (const g of bad) {
  try {
    console.log("ok", g());
  } catch (e) {
    console.log((e as Error).name, (e as Error).message);
  }
}
