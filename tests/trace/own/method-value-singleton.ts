// Singleton method invocation keeps JS identity, evaluation order and checked this.
class SingleMethod {
  constructor(public n: number) {}
  add(x: number): number { return this.n + x; }
  detached(x: number): number { return x * 2; }
}
class SameMethod extends SingleMethod {}
class OtherMethod extends SingleMethod {
  override add(x: number): number { return this.n - x; }
}
const a = new SingleMethod(10);
const b = new SameMethod(20);
console.log(a.add === a.add, a.add === b.add, a.add === new OtherMethod(1).add);
let effects = '';
function receiver(): SingleMethod { effects += 'r'; return b; }
function argument(): number { effects += 'a'; return 3; }
function callOne(o: SingleMethod): number {
  const f = o.add;
  return f.call(receiver(), argument());
}
console.log(callOne(a), effects);
const unbound = a.detached;
console.log(unbound(4), unbound.call(null, 5), unbound.call(undefined, 6));
const functions: ((x: number) => number)[] = [a.add];
for (let i = 0; i < 2; i++) {
  try { console.log(functions[i]!.call(b, 2)); }
  catch (e) { console.log(e instanceof TypeError); }
}
// A null receiver still throws when the body reads this.
try { const f = a.add; console.log(f.call(null, 2)); }
catch (e) { console.log(e instanceof TypeError); }

// Optional-reference null encodes undefined; keep the sentinel boundary intact.
function optionalThis(o: SingleMethod | undefined): number {
  const f = a.detached;
  return f.call(o, 7);
}
console.log(optionalThis(a), optionalThis(undefined));
console.log(a.add.apply(b, [4]), a.add.bind(b)(5));
