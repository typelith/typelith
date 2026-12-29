// leaving for-of early calls the iterator's return() (a generator runs finally), for await takes [Symbol.asyncIterator]:
// both read the method value and then call it with the receiver
function* gen(tag: string): Generator<number> {
  try {
    yield 1;
    yield 2;
    yield 3;
  } finally {
    console.log(tag, "closed");
  }
}
for (const x of gen("break")) {
  console.log("for-of", x);
  if (x === 2) break;
}
function firstOver(n: number): number {
  for (const x of gen("return")) {
    if (x > n) return x;
  }
  return -1;
}
console.log("first", firstOver(1));
try {
  for (const x of gen("throw")) {
    if (x === 1) throw "boom";
  }
} catch (e) {
  console.log("caught", e);
}
for (const x of gen("complete")) console.log("all", x);
async function* agen(): AsyncGenerator<number> {
  try {
    yield 10;
    yield 20;
    yield 30;
  } finally {
    console.log("async closed");
  }
}
async function main(): Promise<void> {
  for await (const x of agen()) {
    console.log("for-await", x);
    if (x === 20) break;
  }
  let sum = 0;
  for await (const x of agen()) sum += x;
  console.log("sum", sum);
}
main().then(() => console.log("main done"));
