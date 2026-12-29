// Reflect.set writes an element of a typed array, converted as an assignment converts it; an index past the end is ignored.
const bytes = new Uint8Array([7, 8]);
for (const [key, value] of [["1", 257], ["0", "3"], [1, 9.7], ["2", 5]] as [string | number, unknown][]) {
  console.log(key, Reflect.set(bytes, key, value), bytes.join(), bytes.length);
}
function checkConversion(key: string): void {
  try { Reflect.set(new Uint8Array(0), key, 1n); }
  catch (e) { if (e instanceof TypeError) return; throw e; }
  throw new Error("missing ToNumber");
}
checkConversion(String(bytes.length - 2));
const floats = new Float32Array(1);
const key: string = "0";
console.log(Reflect.set(floats, key, 0.5), floats[0], Reflect.set(floats, "0", 1.5), floats[0]);
