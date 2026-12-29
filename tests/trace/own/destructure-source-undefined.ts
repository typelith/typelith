// The default's context must not exclude undefined from the source literal's storage.
const [a = 3, b] = [undefined, 5];
console.log(a, b);
let c: number;
[c = 4] = [undefined, 5];
console.log(c);
const [d = 6] = [undefined, ...[5]];
console.log(d);

function* g(): Generator<number, void, number> {
  let x: number;
  let y: number | undefined;
  [x = yield 1, y] = [undefined, 5];
  console.log(x, y);
  [c = yield 2] = [undefined, 5];
  console.log(c);
}
const it = g();
console.log(JSON.stringify(it.next()));
console.log(JSON.stringify(it.next(10)));
console.log(JSON.stringify(it.next(20)));
