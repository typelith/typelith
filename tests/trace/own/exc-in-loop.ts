// try/catch inside loops with continue/break inside catch.
const inputs = ["4", "x", "16", "", "-9", "25", "stop", "36"];
const results: number[] = [];
for (const s of inputs) {
  try {
    if (s === "stop") break;
    if (s === "") throw new Error("empty");
    const n = Number(s);
    if (Number.isNaN(n)) throw new TypeError(`NaN from ${s}`);
    if (n < 0) throw new RangeError("negative");
    results.push(Math.sqrt(n));
  } catch (e) {
    if (e instanceof RangeError) {
      results.push(-1);
      continue;
    }
    console.log("skip:", e instanceof Error ? e.message : "?");
  }
}
console.log(results.join(","));
let i = 0;
while (true) {
  try {
    i++;
    if (i === 3) throw new Error("three");
    if (i > 5) break;
  } catch (e) {
    console.log("caught at", i);
  }
}
console.log("final", i);
