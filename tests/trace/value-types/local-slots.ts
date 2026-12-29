// Local slot groups: declaration order, simultaneous assignment, boxed boundaries and save-site fallback.
class Pair {
  readonly x: number;
  readonly y: number;
  constructor(y: number, x: number) { this.y = y; this.x = x; }
}
class Ref { n = 1; }
class Nested { constructor(readonly a: Pair, readonly ref: Ref, readonly label: string) {} }
let sequence = 0;
function mark(n: number): number { sequence = sequence * 10 + n; return n; }
function localSwap(n: number): number {
  let v = new Pair(mark(1), mark(2));
  for (let i = 0; i < n; i++) {
    if (i % 2 === 0) v = new Pair(v.x, v.y);
    else v = new Pair(v.y + 1, v.x + 2);
  }
  const copy = v;
  return copy.x * 100 + copy.y;
}
console.log(localSwap(4), sequence);
function nested(): number {
  const ref = new Ref();
  const v = new Nested(new Pair(3, 4), ref, 'leaf');
  const p = v.a;
  ref.n++;
  console.log(v.label, v.ref.n, v.a.x, v.a.y);
  return p.x * 10 + p.y;
}
console.log(nested());
let effects = 0;
class Effect {
  readonly initial = mark(3);
  readonly total: number;
  constructor(readonly x: number, readonly y: number) { effects++; this.total = x + y; }
}
function nontrivial(): number {
  let v = new Effect(mark(4), mark(5));
  v = new Effect(v.y, v.x);
  return v.total + v.initial;
}
console.log(nontrivial(), effects, sequence);
function fromBox(u: unknown): number { const v = u as Pair; return v.x + v.y; }
console.log(fromBox(new Pair(6, 7) as unknown));
try { fromBox(undefined); } catch { console.log('checked'); }
function forward(v: Pair): Pair { return new Pair(v.x, v.y); }
function fallback(): number {
  let v = new Pair(8, 9);
  v = forward(v);
  const b = v as unknown;
  const a = [v];
  const f = () => v.x;
  try { v = new Pair(10, 11); } finally { console.log(f(), (b as Pair).x, a[0]!.x); }
  return (v = new Pair(12, 13)).x;
}
console.log(fallback());
function assignmentResult(): number { let v = new Pair(14, 15); return (v = new Pair(16, 17)).y; }
console.log(assignmentResult());
function localBranch(n: number): number {
  let v = new Pair(n, n + 1);
  if (n > 0) v = new Pair(v.x + 2, v.y + 3);
  return v.x + v.y;
}
function inlineCaller(n: number): number {
  let sum = 0;
  for (let i = 0; i < n; i++) sum += localBranch(i);
  return sum;
}
console.log(inlineCaller(2));
function retainedCopy(n: number): number {
  let v = new Pair(1, 2);
  if (n > 0) v = new Pair(3, 4);
  const copy = v;
  for (let i = 0; i < n; i++) v = new Pair(v.x + 1, v.y + 2);
  return copy.x * 1000 + copy.y * 100 + v.x * 10 + v.y;
}
console.log(retainedCopy(2));
