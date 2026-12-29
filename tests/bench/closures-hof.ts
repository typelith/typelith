// tools/bench.mjs: closures and array higher-order functions (map / filter / reduce / forEach with arrow callbacks).
function counter(step: number): () => number {
  let n = 0;
  return () => (n += step);
}
const xs: number[] = [];
for (let i = 0; i < 1000; i++) xs.push(i);
let acc = 0;
const tick = counter(3);
for (let round = 0; round < 30000; round++) {
  const k = round % 13;
  const ys = xs.map((x) => x * k + 1);
  const zs = ys.filter((y) => (y & 3) === 1);
  acc += zs.reduce((a, b) => a + b, 0);
  xs.forEach((x) => {
    if (x === k) acc += tick();
  });
}
console.log(acc);
