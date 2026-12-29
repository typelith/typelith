// The dynamic-`this` probes split out of reflect-trampoline.ts (a method read through Reflect.get and applied with a receiver);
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
const method = Reflect.get<unknown>(o, (keys[2] as string));
console.log(Reflect.apply<number>(method, o, [1, 2, 3]));
