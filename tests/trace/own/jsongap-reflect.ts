import { reflect } from "lith:reflect";
class Row {
  n = 4;
  @reflect get 0(): number { return this.n; }
  @reflect set "1"(v: number) { this.n = v; }
  @reflect get [2](): number { return this.n * 2; }
}
const row = new Row();
let n = 6;
const obj = { get 0() { return n; }, set "1"(v: number) { n = v; }, get [2]() { return 2 * n; } };
function probe(o: object, i: number): void {
  console.log(Reflect.get<number>(o, i), Reflect.set(o, i + 1, 12), Reflect.get<number>(o, i + 2));
}
probe(row, 0);
probe(obj, 0);
