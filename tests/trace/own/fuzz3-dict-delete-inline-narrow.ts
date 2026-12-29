// fuzz3 (fuzz-mir.mjs dict family, seed 68856): an absent dictionary key is read first (c1 = d[k], undefined), then written with d[k] = rm(c1); after delete d[k],
// const c2 = d[k] is read, typeof c2 is narrowed inline in a ternary and written back to d[k], and lith throws TypeError (JS: c2 is undefined and "!" is written).
// Removing the first read of the absent key, or replacing the typeof of the second block with a function rm(c2), stops the throw. Like fuzz-dict-deleted-let this is "read after delete" with a different trigger, possibly the same root cause. Not fixed.
type D = Record<string, number | string | undefined>;
const rm = (c: number | string | undefined): number | string => typeof c === "number" ? c + 1 : (c ?? "") + "!";
function viaInline(): string {
  const d: D = { x: 1 };
  const k = "q";
  const c1 = d[k];
  d[k] = rm(c1);
  delete d[k];
  const c2 = d[k];
  d[k] = typeof c2 === "number" ? c2 + 1 : (c2 ?? "") + "!";
  return String(d[k]);
}
function viaCall(): string {
  const d: D = { x: 1 };
  const k = "q";
  const c1 = d[k];
  d[k] = rm(c1);
  delete d[k];
  const c2 = d[k];
  d[k] = rm(c2);
  return String(d[k]);
}
for (const f of [viaInline, viaCall]) {
  try { console.log(f.name, f()); } catch (e) { console.log(f.name, "threw", e instanceof TypeError); }
}
