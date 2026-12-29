// @deviation: #1 — Checks casts to literal option types.
try {
  Intl.supportedValuesOf("colour" as "unit");
} catch (e) {
  console.log((e as Error).name, (e as Error).message);
}
