// the TypeError thrown by the emitter is std's TypeError object (lith_cg_raise → @lang throwTypeError)
const xs: unknown[] = ["a", 1];
try {
  const n = xs[0] as number;
  console.log(n + 1);
} catch (e) {
  console.log(e instanceof TypeError, e instanceof Error);
}
const e = new RangeError("boom");
console.log(e.name, e.message, String(e));
