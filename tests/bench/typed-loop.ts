// tools/bench.mjs: Float64Array / Int32Array element loops (prefix sums, dot products, a histogram).
const N = 1 << 16;
const xs = new Float64Array(N);
const ys = new Float64Array(N);
const hist = new Int32Array(256);
for (let i = 0; i < N; i++) {
  xs[i] = (i % 97) * 0.5;
  ys[i] = (i % 89) * 0.25;
}
let total = 0;
for (let round = 0; round < 1000; round++) {
  let dot = 0;
  for (let i = 0; i < N; i++) dot += xs[i]! * ys[i]!;
  for (let i = 1; i < N; i++) xs[i] = xs[i - 1]! * 0.5 + xs[i]! * 0.5;
  for (let i = 0; i < N; i++) hist[(i + round) & 255] = hist[(i + round) & 255]! + 1;
  total += dot;
}
let h = 0;
for (let i = 0; i < 256; i++) h += hist[i]! * (i + 1);
console.log(total.toFixed(3), h);
