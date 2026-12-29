// Each target admits values beyond the initializer. Exercise that declared type after the write.
type Item = { n: number | string };
class Store {
  array: (number | string)[] = [];
  item: Item = { n: 0 };
  get list(): (number | string)[] { return this.array; }
  set list(v: (number | string)[]) { this.array = v; }
  get record(): Item { return this.item; }
  set record(v: Item) { this.item = v; }
}
class Child extends Store {
  #array: (number | string)[] = [];
  #item: Item = { n: 0 };
  run(): void {
    this.array = [1];
    this.array[0] = "named";
    this.item = { n: 2 };
    this.item.n = "field";
    console.log(this.array[0], this.item.n);
    this.#array = [3];
    this.#array[0] = "private";
    this.#item = { n: 4 };
    this.#item.n = "hidden";
    console.log(this.#array[0], this.#item.n);
    super.list = [5];
    super.list[0] = "super";
    super.record = { n: 6 };
    super.record.n = "setter";
    console.log(this.array[0], this.item.n);
  }
}
new Child().run();
const lists: (number | string)[][] = [];
const records: Item[] = [];
lists[0] = [7];
records[0] = { n: 8 };
lists[0][0] = "indexed";
records[0].n = "element";
console.log(lists[0][0], records[0].n);
