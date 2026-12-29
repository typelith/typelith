// throw / catch of Error values.
function risky(n: number): number {
  if (n < 0) throw new Error(`negative: ${n}`);
  if (n === 0) throw new RangeError("zero");
  return n * 2;
}
for (const n of [3, -1, 0, 5]) {
  try {
    console.log("ok", risky(n));
  } catch (e) {
    if (e instanceof RangeError) console.log("range", e.message, e.name);
    else if (e instanceof Error) console.log("error", e.message, e.name);
  }
}
try {
  throw new TypeError("type!");
} catch (e) {
  console.log(e instanceof TypeError, e instanceof Error, e instanceof RangeError);
}
let reached = false;
try {
  console.log("before");
  throw new Error("x");
} catch {
  reached = true;
}
console.log(reached);
