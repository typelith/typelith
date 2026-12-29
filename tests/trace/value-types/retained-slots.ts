// A copy of a branch phi must own its leaf slots before the source is updated in a loop.
class Pair { constructor(readonly x: number, readonly y: number) {} }
class Nested { constructor(readonly p: Pair, readonly z: number) {} }
class Holder { constructor(public value: Nested) {} }
function swap(v: Pair): Pair { return new Pair(v.y, v.x); }
function retained(n: number): void {
  let v = new Pair(1, 2);
  if (n > 0) v = new Pair(3, 4);
  const copy = v;
  for (let i = 0; i < n; i++) v = new Pair(v.x + 1, v.y + 2);
  console.log(copy.x, copy.y, v.x, v.y);
  const beforeCall = v;
  v = swap(v);
  console.log(beforeCall.x, beforeCall.y, v.x, v.y);
  const h = new Holder(new Nested(v, 9));
  const saved = h.value;
  h.value = new Nested(swap(h.value.p), 10);
  console.log(saved.p.x, saved.p.y, saved.z, h.value.p.x, h.value.p.y, h.value.z);
}
retained(2);
retained(0);
