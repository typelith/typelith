// m4-insert-drc rule C (Birth 0→1, 2→3): an allocation result counted in the same block, separated only by non-throwing instructions, is not registered as a ZCT birth.
// Covers capture boxes into closures, new closures / objects / arrays written to globals and captured variables, nested object literals, new objects in coroutine frames, and old values that get overwritten
// or dropped (an upgraded object has count 1, and overwriting brings it to zero through rc.dec so it is reclaimed as usual; reading the wrong object gives a wrong checksum).

class Box {
  v: number;
  constructor(v: number) {
    this.v = v;
  }
}

function counter(step: number): () => number {
  let n = 0;
  return () => (n += step);
}

let latest: Box = new Box(0);
let fns: (() => number)[] = [];
let shape: { inner: { k: number }; tag: string } = { inner: { k: 0 }, tag: "" };
let sum = 0;

function churn(round: number): void {
  latest = new Box(round);
  shape = { inner: { k: round * 2 }, tag: "r" + round };
  const tick = counter(round);
  fns = [tick, counter(1)];
  sum += latest.v + shape.inner.k + tick() + fns[1]!();
}

function captureFresh(seed: number): () => number {
  let holder = new Box(seed);
  const read = (): number => holder.v;
  holder = new Box(seed + 1);
  return read;
}

function* frames(n: number): Generator<number> {
  let b = new Box(0);
  for (let i = 0; i < n; i++) {
    b = new Box(b.v + i);
    yield b.v;
  }
}

for (let round = 0; round < 2000; round++) churn(round);
let fresh = 0;
for (let i = 0; i < 1000; i++) fresh += captureFresh(i)();
let gen = 0;
for (const v of frames(500)) gen += v;
console.log(sum, latest.v, shape.inner.k, shape.tag, fns.length, fresh, gen);
