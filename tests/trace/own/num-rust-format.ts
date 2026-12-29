// Exact formatting strings and RangeError ordering, including non-finite invalid pairs.
const xs = [-0, 0, 0.5, -0.5, 1.25, -1.25, 1.005, 9.99, -0.0001, 5e-324, 1e21, 9.999999999999999e20, Number.MAX_VALUE, NaN, Infinity, -Infinity];
const ds = [NaN, -Infinity, -1, -0.9, -0, 0, 1, 1.9, 2, 100, 100.9, 101, Infinity];
for (const x of xs) {
  console.log(x.toFixed(), x.toExponential(), x.toPrecision());
  for (const d of ds) {
    try { console.log(x.toFixed(d)); } catch (e) { console.log((e as Error).name, (e as Error).message); }
    try { console.log(x.toExponential(d)); } catch (e) { console.log((e as Error).name, (e as Error).message); }
    try { console.log(x.toPrecision(d)); } catch (e) { console.log((e as Error).name, (e as Error).message); }
  }
}
// A formatted result survives later formats and interleaved regular expressions.
const saved = (1.25).toFixed(100);
const re = new RegExp("a", "g");
console.log(re.test("ab"), (9.99).toPrecision(1), saved, re.test("ab"));
