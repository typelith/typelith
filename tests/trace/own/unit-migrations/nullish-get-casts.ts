// @deviation: #1 — Explicit casts are checked before the value is used; Node erases them.
for (const value of [3, true]) {
  try { console.log((value as unknown as { missing: unknown }).missing); }
  catch (e) { console.log(e instanceof TypeError); }
}
