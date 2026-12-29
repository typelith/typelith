// @deviation: #1 — Explicit casts are checked before the value is used; Node erases them.
interface View { m(x: number): number; }
function run(v: View): void { console.log("entered"); v.m(1); }
for (const value of [null, undefined]) {
  try { run(value as unknown as View); } catch (e) { console.log(e instanceof TypeError); }
}
