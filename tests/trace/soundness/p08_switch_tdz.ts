// Soundness probe p08_switch_tdz. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
// References in other case clauses of a switch are checked as forward references (box + hole), so f(1) throws ReferenceError.
function f(k: number): void {
  switch (k) {
    case 0: let y = 5; console.log(y); break;
    case 1: y = 3; console.log(y); break;
  }
}
try { f(1); } catch (e) { console.log("ReferenceError?", e instanceof ReferenceError); }
