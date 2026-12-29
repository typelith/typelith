// @deviation: #1 — An element of a Sub[] aliased as Base[] that holds another Base subclass fails the Sub check
// at the call that uses it (TypeError; JS prints -10). Release must not devirtualize the call to Sub.m on the
// element's static type and run Sub.m on the Other object (it read Sub's fields off an Other); dev and release agree.
class Base { m(): number { return 0; } }
class Sub extends Base {
  a: number = 1;
  b: number = 2;
  c: number = 3;
  override m(): number { return this.a + this.b + this.c; }
}
class Other extends Base { override m(): number { return -1; } }
function call(b: Base): number { return b.m(); }
const real: Sub[] = [new Sub()];
let t = 0;
for (let i = 0; i < 10; i++) t += call(real[0]!);
console.log(t);
const subs: Sub[] = [];
const bases: Base[] = subs;
bases.push(new Other());
let s = 0;
for (let i = 0; i < 10; i++) s += call(subs[0]!);
console.log(s);
