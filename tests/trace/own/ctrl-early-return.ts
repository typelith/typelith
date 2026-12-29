// Early returns from loops and nested blocks.
function indexOf(xs: number[], v: number): number {
  for (let i = 0; i < xs.length; i++) {
    if (xs[i] === v) return i;
  }
  return -1;
}
console.log(indexOf([5, 6, 7], 7), indexOf([5, 6, 7], 8), indexOf([], 1));
function firstSquareAbove(limit: number): number {
  let i = 0;
  while (true) {
    if (i * i > limit) {
      return i * i;
    }
    i++;
  }
}
console.log(firstSquareAbove(50), firstSquareAbove(0));
function check(n: number): string {
  if (n < 0) return "neg";
  for (let i = 2; i * i <= n; i++) {
    if (n % i === 0) {
      return `composite(${i})`;
    }
  }
  return n < 2 ? "unit" : "prime";
}
for (const n of [-3, 0, 1, 2, 9, 13, 91, 97]) console.log(n, check(n));
function noReturn(n: number): void {
  if (n > 0) {
    console.log("positive");
    return;
  }
  console.log("non-positive");
}
noReturn(1);
noReturn(-1);
