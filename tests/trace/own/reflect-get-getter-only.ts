// Computed-key Reflect on @reflect accessors. A getter without a setter reads (instance, static, numeric and quoted names),
// Reflect.set on it answers false, and an @reflect method can be read and replaced, all as in JS.
import { reflect } from "lith:reflect";
class A {
  #v = 7;
  @reflect get v(): number { return this.#v; }
  @reflect get 0(): string { return "zero"; }
  @reflect get "k-1"(): string { return "dash"; }
  @reflect static get s(): number { return 9; }
  @reflect m(): number { return 1; }
}
const a = new A();
const keys = ["v", String(0), ["k", "1"].join("-"), "s", "m"];
console.log(Reflect.get<number>(a, keys[0] as string));
console.log(Reflect.get<string>(a, keys[1] as string));
console.log(Reflect.get<string>(a, keys[2] as string));
console.log(Reflect.get<number>(A, keys[3] as string));
console.log(Reflect.has(a, keys[1] as string), Reflect.set(a, keys[0] as string, 1), a.v);
console.log(typeof Reflect.get<unknown>(a, keys[4] as string));
const lit = { get w(): number { return 5; } };
console.log(Reflect.get<number>(lit, ["w"].join("")));
