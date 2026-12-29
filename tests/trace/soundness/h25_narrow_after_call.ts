// Soundness probe h25_narrow_after_call. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
class O { x: number | string = 1; }
function mutate(o: O): void { o.x = "s"; }
function f(o: O): void {
  if (typeof o.x === "number") {
    mutate(o);
    const n: number = o.x;
    console.log(n, typeof n);
  }
}
f(new O());
