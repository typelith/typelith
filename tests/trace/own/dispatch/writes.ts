class Base {
  static value = 1;
  static read(): number { return 2; }
}
class Derived extends Base {}
function write(target: { value: number }): void { target.value = 3; }
try { write(Base); } catch { console.log("failed base"); }
console.log(Base.value, Derived.value);
try { write(Derived); } catch { console.log("failed derived"); }
console.log(Base.value, Derived.value);
function batch(target: { value: number; read: () => number }): void { Object.assign(target, { value: 4, read: () => 5 }); }
try { batch(Derived); } catch { console.log("failed batch"); }
console.log(Base.value, Derived.value, Base.read(), Derived.read());
function observe(o: { value: number; read(): number }): void { console.log(o.value, o.read()); }
class Leaf extends Derived {}
observe(Base);
observe(Derived);
observe(Leaf);

// A super write creates an own shadow. Direct method assignment is rejected.
class Parent { read(_x: number): number { return 1; } }
class A extends Parent {
  replace(): void { super.read = () => 7; }
}
class B { read(_x: number): number { return 2; } }
function replace(x: A | B): number {
  if (x instanceof A) x.replace();
  return 0;
}
function unionRead(x: A | B): number { return x.read(replace(x)); }
function install(x: Record<string, number>): void { x["value"] = 9; }
const a = new A();
if (unionRead(a) !== 1) throw new Error("callee read after argument");
if (unionRead(a) !== 7 || unionRead(new B()) !== 2) throw new Error("union shadow");
class Target { value = 1; }
const target = new Target();
install(target as unknown as Record<string, number>);
if (target.value !== 9) throw new Error("dictionary shadow");
