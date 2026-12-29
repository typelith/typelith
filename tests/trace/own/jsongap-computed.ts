// @deviation: #28 — "writing fields, calling getters / setters and taking method values only for @reflect members", otherwise computed Reflect access throws TypeError.
class Row {
  n = 1;
  get 0(): number { return this.n; }
  set "1"(v: number) { this.n = v; }
}
const row = new Row();
function probe(i: number): void {
  try { console.log(Reflect.get<number>(row, i)); } catch (e) { console.log((e as Error).name); }
  try { console.log(Reflect.set(row, i + 1, 9)); } catch (e) { console.log((e as Error).name); }
  console.log(row.n);
}
probe(0);
