// Same allocation site, distinct writable copies. An alias must see the write.
function table(): number[] {
  return [0, 1, 2, 3, -0, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
}
const a = table(), b = table(), alias = a;
alias[4] = 99;
a.push(16);
console.log(a === b, a[4], b.length, 1 / b[4]!, a.length);
console.log(table().length, table()[15]);

const sparse = [0, 0, 0, -0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 42];
const zero = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const repeat = [-2, -2, -2, -2, -2, -2, -2, -2, -2, -2, -2, -2, -2, -2, -2, -2];
console.log(sparse.join(), 1 / sparse[3]!, 1 / sparse[2]!, zero.join(), repeat.join());
const special = [NaN, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, -0];
console.log(Number.isNaN(special[0]), 1 / special[15]!);

// Growth of Value storage leaves unread positions undefined. Explicit undefined is an element.
const grown: (number | undefined)[] = [undefined, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 7];
grown.length = 20;
grown[19] = 9;
console.log(grown.length, grown[16] === undefined, grown.join("|"));

function step(n: number): number {
  console.log("step", n);
  if (n === 2) throw new Error("stop");
  return n;
}
try {
  const x = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, step(1), step(2), step(3)];
  console.log(x.length);
} catch (e) {
  console.log((e as Error).message);
}
