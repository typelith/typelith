// @deviation: #28 — computed-key writes reject values outside the declared member type.
import { reflect } from "lith:reflect";
class Base { x = 1; }
class Child extends Base { y = 2; }
class Other { z = 3; }
const marker = { message: "original" };
class Example {
  @reflect item: Base = new Base();
  @reflect get boom(): number { throw marker; }
  @reflect set boom(v: number) { if (v > 0) throw marker; }
  @reflect sum(a: number, ...rest: number[]): number {
    for (const n of rest) a += n;
    return a + this.item.x;
  }
}
const o = new Example();
const keys = ["item", "boom", "sum"];
console.log(Reflect.set(o, (keys[0] as string), new Child()), o.item.x);
try { Reflect.set(o, (keys[0] as string), new Other()); } catch (e) { console.log((e as Error).name); }
try { Reflect.get<unknown>(o, (keys[1] as string)); } catch (e) { console.log(e === marker); }
try { Reflect.set(o, (keys[1] as string), 1); } catch (e) { console.log(e === marker); }
const method = Reflect.get<unknown>(o, (keys[2] as string));
console.log(Reflect.apply<number>(method, o, [1, 2, 3]));
console.log(Object.keys(o).join(","));

const secret = { x: 1 };
console.log(typeof Math, typeof JSON, secret.x);
