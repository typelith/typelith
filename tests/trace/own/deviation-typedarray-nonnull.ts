// @deviation: #1 — Node erases !, Lith checks it before arithmetic.
function component(values: Float32Array, index: number): number {
  return values[index]!;
}

const values = new Float32Array([0, 2]);
console.log(component(values, 0), component(values, 1));
console.log(values[values.length]);
try {
  console.log(component(values, values.length) - 1);
} catch (e) {
  if (!(e instanceof TypeError)) throw e;
  console.log(e.name, e.message);
}
