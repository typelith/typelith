function observeZero(x: number): void {
  console.log(Object.is(x * 1, -0), Object.is(Math.ceil(-0.5), -0), 1 / x === -Infinity);
}
observeZero(-0);
observeZero(0);

const floats = new Float64Array(2);
floats[1] = -0;
const view = new DataView(floats.buffer);
console.log(Object.is(floats[1], -0), Object.is(view.getFloat64(8, true), -0));
console.log(Object.is(Math.sin(-0), -0), Object.is(Math.round(-0.5), -0));
floats.sort();
console.log(Object.is(floats[0], -0), Object.is(floats[1], 0));
