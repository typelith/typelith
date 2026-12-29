// indexOf, lastIndexOf, includes, fill and set of every element kind: values that the kind cannot hold, NaN and -0, relative
// starts, and ranges longer than any block.
const N = 5000;
const make = (): (Int8Array | Uint8Array | Uint8ClampedArray | Int16Array | Uint16Array | Int32Array | Uint32Array | Float32Array | Float64Array)[] =>
  [new Int8Array(N), new Uint8Array(N), new Uint8ClampedArray(N), new Int16Array(N), new Uint16Array(N), new Int32Array(N), new Uint32Array(N), new Float32Array(N), new Float64Array(N)];
const names = ["Int8", "Uint8", "Uint8Clamped", "Int16", "Uint16", "Int32", "Uint32", "Float32", "Float64"];
const wanted = [0, -0, 1, -1, 127, 128, 255, 256, -128, -129, 65535, 65536, 4294967295, 4294967296, 0.5, 1.5, NaN, Infinity, -Infinity, 1e300, 0.1];
for (const [kind, a] of make().entries()) {
  a[7] = 1; a[4100] = 1; a[8] = 255; a[9] = -1; a[10] = 0.5; a[11] = 128; a[12] = -128; a[13] = 65535; a[14] = NaN; a[15] = Infinity; a[16] = 0.1; a[N - 1] = 4294967295;
  console.log(names[kind]);
  for (const x of wanted) {
    console.log(" ", x, a.indexOf(x), a.lastIndexOf(x), a.includes(x), a.indexOf(x, 9), a.lastIndexOf(x, 4099), a.lastIndexOf(x, -N + 8), a.indexOf(x, -2), a.includes(x, -1));
  }
  console.log(" ", a.indexOf(1, 7), a.indexOf(1, 8), a.lastIndexOf(1, 7), a.lastIndexOf(1, 6), a.indexOf(1, N), a.indexOf(1, -Infinity), a.lastIndexOf(1, -N - 1), a.lastIndexOf(1, Infinity), a.indexOf(1, 6.9), a.indexOf(1, NaN));
  const part = a.subarray(5, 20);
  console.log(" ", part.indexOf(1), part.lastIndexOf(1), part.indexOf(1, 3), part.includes(128), a.subarray(3, 3).indexOf(0));
  // fill
  let bad = 0;
  for (const [from, to] of [[0, N], [1, 2], [3, 3], [5, 4], [1, 4998], [-3, N], [10, 2059], [10, 2058], [0, 4097]] as const) {
    a.fill(0);
    a.fill(3, from, to);
    const start = from < 0 ? N + from : from;
    for (let i = 0; i < N; i++) if (a[i] !== (i >= start && i < to ? 3 : 0)) bad++;
  }
  a.fill(300.7, 1, 3); a.fill(-1.5, 3, 5); a.fill(NaN, 5, 7);
  console.log("  fill", bad, Array.from(a.subarray(0, 8)).join(" "));
}
// set between all kinds
const values = [0, 1, -1, 127, 128, 200, 255, 256, 300, 32768, 65535, 65536, 2147483647, 2147483648, 4294967295, 0.5, 1.5, 2.5, 254.5, -0.5, NaN, Infinity, -Infinity, 1e20];
for (const [source, from] of make().entries()) {
  from.set(values, 2);
  for (const [kind, to] of make().entries()) {
    to.set(from.subarray(2, 2 + values.length), 1);
    console.log(names[source], names[kind], Array.from(to.subarray(0, values.length + 2)).join(" "));
  }
}
// overlapping kinds in one buffer
const shared = new ArrayBuffer(64);
const bytes = new Uint8Array(shared);
for (let i = 0; i < 64; i++) bytes[i] = i;
new Uint16Array(shared, 0, 16).set(bytes.subarray(4, 20));
console.log(bytes.join(" "));
bytes.set(bytes.subarray(0, 10), 3);
console.log(bytes.join(" "));
// sources that are not typed arrays
const target = new Uint8Array(6);
target.set([1.9, -1, 256.5, NaN, 1e20], 1);
console.log(target.join(" "));
target.set({ length: 3, 0: 7, 1: 8, 2: 9 });
console.log(target.join(" "));
target.set([]);
new Uint8ClampedArray(target.buffer).set([300, -5, 2.5, 3.5]);
console.log(target.join(" "));
for (const f of [() => target.set([1, 2], 5), () => target.set([1], -1), () => target.set(new Uint8Array(7)), () => target.set(new Float32Array(3), 4)]) {
  try { f(); console.log("no error"); } catch (e) { console.log((e as Error).name); }
}
