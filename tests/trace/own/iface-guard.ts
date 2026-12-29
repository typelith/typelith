// Nominal flow facts require a stable binding and a dominating instanceof guard.
interface Shape { w: number; }
class A { w = 11; }
class B { h = 23; w = 37; }
function direct(o: Shape): number {
  if (o instanceof A) return o.w;
  return o.w;
}
function early(o: Shape): number {
  if (!(o instanceof A)) return -1;
  return o.w;
}
function chain(o: Shape): number {
  let n = 0;
  if (o instanceof A && o.w > 0 && o.w < 20) n = o.w;
  return n + o.w;
}
function negatedElse(o: Shape): number {
  if (!(o instanceof A)) return o.w;
  else return o.w + 1;
}
function falseOr(o: Shape): number {
  return !(o instanceof A) || o.w === 11 ? 1 : 0;
}
function reassigned(o: Shape, other: Shape): number {
  if (o instanceof A) {
    o = other;
    return o.w;
  }
  return 0;
}
function earlyReassigned(o: Shape, other: Shape): number {
  if (!(o instanceof A)) return 0;
  o = other;
  return o.w;
}
function captured(o: Shape, other: Shape): number {
  let read = (): number => 0;
  if (o instanceof A) read = (): number => o.w;
  o = other;
  return read();
}
function nestedWrite(o: Shape, other: Shape): number {
  const write = (): void => { o = other; };
  if (o instanceof A) {
    write();
    return o.w;
  }
  return 0;
}
function closureEarly(o: Shape, other: Shape): number {
  if (!(o instanceof A)) return 0;
  const read = (): number => o.w;
  o = other;
  return read();
}
// A disjunction being true does not prove its left guard, nor does a conjunction being false.
function unprovenOr(o: Shape, yes: boolean): number {
  if (o instanceof A || yes) return o.w;
  return 0;
}
function unprovenAnd(o: Shape, yes: boolean): number {
  if (!(o instanceof A) && yes) return 0;
  else return o.w;
}
const a = new A();
const b = new B();
const plain: Shape = { w: 53 };
console.log("guards", direct(a), direct(b), early(a), early(b), chain(a), chain(b), negatedElse(a), negatedElse(b), falseOr(a), falseOr(b));
console.log("writes", reassigned(a, b), reassigned(a, plain), earlyReassigned(a, b), captured(a, b), captured(a, plain), nestedWrite(a, b), closureEarly(a, plain));
console.log("unproven", unprovenOr(b, true), unprovenOr(plain, true), unprovenAnd(b, false), unprovenAnd(plain, false));
