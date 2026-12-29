// await in loops: accumulators across suspension points, continue / break, nested loops
async function sum(n: number): Promise<number> {
  let s = 0;
  for (let i = 0; i < n; i++) {
    s += await i;
    if (i % 2 === 0) continue;
    console.log("i", i, "s", s);
  }
  let j = 0;
  while (true) {
    j = (await j) + 1;
    if (j > 3) break;
  }
  let pairs = 0;
  for (let x = 0; x < 3; x++) {
    for (let y = 0; y < x; y++) {
      pairs += await (x * 10 + y);
    }
  }
  console.log("pairs", pairs);
  return s + j;
}

async function cond(flag: boolean): Promise<string> {
  const v = flag ? await "yes" : "no";
  const w = (await 0) === 0 && flag;
  return v + " " + w;
}

sum(5).then((v) => console.log("sum", v));
cond(true).then((v) => console.log("cond", v));
cond(false).then((v) => console.log("cond", v));
