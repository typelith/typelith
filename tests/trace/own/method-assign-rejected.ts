// @deviation: #57 — Assigning to a method name of an object literal (a method that reads `this`) or of a class throws TypeError (compiled methods are not replaceable in the subset); Node replaces the method
const lit = { n: 1, m(): number { return this.n; } };
class Holder {
  m(): number { return 1; }
}
const held = new Holder();
function replaceHeld(o: { m: () => number }): void {
  o.m = () => 3;
}
try { lit.m = () => 2; console.log("literal replaced"); } catch (e) { console.log("literal", e instanceof TypeError); }
try { replaceHeld(held); console.log("class replaced"); } catch (e) { console.log("class", e instanceof TypeError); }
console.log(lit.m(), held.m());
