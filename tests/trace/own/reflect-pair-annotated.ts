// @reflect accessors that have both a getter and a setter (the S1 property row carries both flags), an
// `accessor` field and a set-only accessor, through computed-key Reflect: reads and writes go through them as in JS.
import { reflect } from "lith:reflect";

class Cell {
  #v = 1;
  @reflect get v(): number { return this.#v; }
  @reflect set v(x: number) { this.#v = x * 2; }
  @reflect accessor auto = 10;
  @reflect set sink(x: number) { this.#v = x; }
  @reflect static get s(): number { return Cell.#s; }
  @reflect static set s(x: number) { Cell.#s = x + 1; }
  static #s = 5;
  peek(): number { return this.#v; }
}
const keys = ["v", "auto", "sink", "s"];
const key = (i: number): string => keys[i] as string;
const c = new Cell();
console.log(Reflect.get<number>(c, key(0)), Reflect.set(c, key(0), 4), c.v, c.peek());
console.log(Reflect.get<number>(c, key(1)), Reflect.set(c, key(1), 11), c.auto);
console.log(Reflect.get<unknown>(c, key(2)), Reflect.set(c, key(2), 3), c.peek());
const C: unknown = Cell;
console.log(Reflect.get<number>(C, key(3)), Reflect.set(C, key(3), 7), Cell.s);
