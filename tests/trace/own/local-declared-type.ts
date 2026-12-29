// PERF3 (m1-lower-hir writeLocal): a local holds its declared type, not its initializer's narrower one. Writes through a
// structural view of a class instance go by the view's members (an added key, a getter-only property), the same in a
// function body and at module top level (where PERF3 keeps top-level-only bindings as init locals). The type-lie variants
// (a wider field type written through the view) are soundness/h02_prop_cov and h20_bool_field.
class C { v: number = 1; get area(): number { return 3; } }
class Point { x = 1; y = 2; }
interface Named { x: number; name?: string }

function inFunction(): void {
  const g: { area: number } = new C();
  try { g.area = 5; console.log("no throw", g.area); } catch (e) { console.log("threw", e instanceof TypeError); }
  const p = new Point();
  const named: Named = p;
  named.name = "origin";
  console.log(named.name, "name" in named, Object.keys(p), JSON.stringify(p));
  let wide: number | undefined = 4;
  wide = wide + 1;
  console.log(wide);
}
inFunction();

const g2: { area: number } = new C();
try { g2.area = 6; console.log("no throw", g2.area); } catch (e) { console.log("threw", e instanceof TypeError); }
const named2: Named = new Point();
named2.name = "top";
console.log(named2.name, Object.keys(named2));
