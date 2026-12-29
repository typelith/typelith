// await inside for / while / do-while / for-of, with break, continue and labels.
function later(v: number): Promise<number> {
  return new Promise((resolve) => setTimeout(() => resolve(v), 1));
}
async function main(): Promise<void> {
  let sum = 0;
  for (let i = 0; i < 5; i++) {
    if (i === 1) continue;
    sum += await later(i);
    if (sum > 6) break;
  }
  console.log("for", sum);
  let n = 0;
  while (n < 3) {
    n = await later(n + 1);
    console.log("while", n);
  }
  let k = 10;
  do {
    k -= await Promise.resolve(4);
  } while (k > 0);
  console.log("do", k);
  const words: string[] = [];
  for (const w of ["x", "y", "z"]) {
    const v = await Promise.resolve(w.toUpperCase());
    if (v === "Y") continue;
    words.push(v);
  }
  console.log("for-of", words.join(""));
  const pairs: string[] = [];
  outer: for (let a = 0; a < 3; a++) {
    for (let b = 0; b < 3; b++) {
      await null;
      if (b === 2) continue outer;
      if (a === 2) break outer;
      pairs.push(`${a}${b}`);
    }
  }
  console.log("labels", pairs.join(","));
  let acc = "";
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 2; j++) {
      if (j === 1 && i === 1) break;
      acc += `${i}${j} `;
    }
    acc += await Promise.resolve("|");
  }
  console.log("inner sync loop", acc);
}
main();
