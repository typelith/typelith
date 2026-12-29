interface Pair<T> { value: T; n?: number }
function pick<T>(depth: number, p: Pair<T>): T {
  if (depth > 0) return pick(depth - 1, p);
  const n = p.n ?? 0;
  if (n === 1) console.log("one");
  if (n === 2) console.log("two");
  if (n === 3) console.log("three");
  if (n === 4) console.log("four");
  if (n === 5) console.log("five");
  if (n === 6) console.log("six");
  if (n === 7) console.log("seven");
  if (n === 8) console.log("eight");
  return p.value;
}
function run(): void {
  const indirect = pick;
  console.log(pick(0, { value: "plain" }), pick(2, { n: 2, value: 42 }), indirect(1, { value: "dynamic", n: 7 }));
}
run();
