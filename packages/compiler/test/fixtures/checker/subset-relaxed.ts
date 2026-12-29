// A bare type parameter flowing to unknown, local function expandos in the declaring block,
// method name / length metadata, and a `this`-free object-literal method behind an interface method signature.
function show<T>(x: T): string {
  return String(x);
}
function makeCounter(start: number) {
  function inner(delta: number): number {
    inner.k += delta;
    return inner.k;
  }
  inner.k = start;
  return { inner };
}
class A {
  static label = "a";
  static who(x: number, y = 2): string {
    return this.label + x + y;
  }
}
interface Named {
  name: string;
  greet(): string;
}
const n1: Named = { name: "n1", greet() { return "I am n1"; } };
const n2: Named = { name: "n2", greet() { return "I am n2"; } };
const c = makeCounter(3);
console.log(show(1), c.inner(2), A.who.name, A.who.length, n1.greet === n2.greet);
