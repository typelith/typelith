// @deviation: #45 — Dev checks a cast to an ambient interface.
function readNumber(n: Number): boolean { return n === 42; }
function readIterable(xs: Iterable<number>): Iterable<number> { return xs; }
console.log(readNumber(42));
console.log(readIterable([1]) !== null);
function checkNumber(x: unknown): void {
  try { console.log(readNumber(x as Number)); }
  catch (e) { console.log(e instanceof TypeError ? "TypeError" : "unexpected"); }
}
checkNumber(null);
checkNumber(undefined);
checkNumber("text");
checkNumber(true);
checkNumber(1n);
