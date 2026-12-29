// `using` and the collector (local-free): the resource is not read again in the block, only by the
// disposal in the finally, while the block allocates heavily. Both the fast path (class) and the dynamic one
// (object literal / interface), sync and across awaits. Run under LITH_GC_STRESS=1 as well.

let checksum = 0;

class Buf {
  data: number[];
  tag: string;
  constructor(n: number) {
    this.data = [];
    for (let i = 0; i < 64; i++) this.data.push(n * 64 + i);
    this.tag = "buf" + n;
  }
  [Symbol.dispose](): void {
    checksum += this.data[63]! + this.tag.length;
  }
}

function literal(n: number): Disposable {
  const data: number[] = [n, n + 1, n + 2];
  return { [Symbol.dispose](): void { checksum += data[2]! * 3; } };
}

function churn(n: number): number {
  const junk: { k: number; s: string }[] = [];
  for (let k = 0; k < 300; k++) junk.push({ k, s: "x" + (k + n) });
  return junk.length;
}

function syncWork(n: number): number {
  using a = new Buf(n);
  using b = literal(n);
  return churn(n);
}

async function asyncWork(n: number): Promise<number> {
  await using a = new Buf(n);
  using b = literal(n);
  let total = 0;
  for (let i = 0; i < 3; i++) {
    total += churn(n + i);
    await null;
  }
  return total;
}

let sum = 0;
for (let i = 0; i < 200; i++) sum += syncWork(i);
console.log("sync", sum, checksum);

for (let i = 0; i < 50; i++) {
  for (using r of [new Buf(i), new Buf(i + 1)]) sum += churn(i) + r.data.length;
}
console.log("for-of", sum, checksum);

const parts: Promise<number>[] = [];
for (let i = 0; i < 20; i++) parts.push(asyncWork(i));
const results = await Promise.all(parts);
console.log("async", results.reduce((x, y) => x + y, 0), checksum);

const stack = new DisposableStack();
for (let i = 0; i < 100; i++) {
  stack.use(new Buf(i));
  churn(i);
}
stack.dispose();
console.log("stack", checksum);
