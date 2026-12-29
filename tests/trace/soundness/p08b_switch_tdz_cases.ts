// TDZ between switch clauses: initialized after fall-through; jumping past the declaration into a later clause (ReferenceError);
// a closure reading it from another clause; a switch at module top level (global + initialization flag).
function f(k: number): void {
  switch (k) {
    case 0: let y = 5; console.log(y);
    case 1: y = 3; console.log(y); break;
    case 2: { const g = (): number => z; let z = 9; console.log(g()); break; }
    case 3: const w = 7; console.log(w); break;
    default: { const fw = (): number => w; console.log(fw()); }
  }
}
f(0);
f(2);
f(3);
try { f(1); } catch (e) { console.log("RE1", e instanceof ReferenceError); }
try { f(4); } catch (e) { console.log("RE4", e instanceof ReferenceError); }
let out = "";
switch (out.length) {
  case 0: let q = 1; out = "a" + q; break;
  case 1: q = 2; break;
}
console.log(out);
function h(k: number): number {
  switch (k) {
    case 0: let c = 1; return c;
    case 1: { const r = (): number => c; return r(); }
  }
  return -1;
}
console.log(h(0));
try { h(1); } catch (e) { console.log("RE5", e instanceof ReferenceError); }
function m(k: number): string {
  switch (k) {
    case 0: return "zero";
    case 1: let s = "one"; return s;
  }
  return "none";
}
console.log(m(0), m(1), m(2));
