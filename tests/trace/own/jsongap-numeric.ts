class Row {
  n = 3;
  get 0(): number { return this.n; }
  set "1"(v: number) { this.n = v; }
  get [2](): number { return this.n * 2; }
}
const row = new Row();
let value = 5;
const obj = {
  get [2](): number { return value * 2; },
  set "1"(v: number) { value = v; },
  get 0(): number { return value; },
};
console.log(row[0], row["2"], obj["0"], obj[2]);
row[1] = 7;
obj["1"] = 8;
console.log(Reflect.get<number>(row, 0), Reflect.get<number>(obj, "2"));
console.log(Reflect.set(row, "1", 9), Reflect.set(obj, 1, 10), row[2], obj[0]);
function pick(i: 0 | 2): void { console.log(row[i], obj[i]); }
pick(0);
pick(2);
function read(o: ArrayLike<number>, i: number): void { console.log(o[i]); }
read(row as unknown as ArrayLike<number>, 2);
read(obj as unknown as ArrayLike<number>, 0);
console.log(Object.keys(row).join(), JSON.stringify(Object.entries(row)), JSON.stringify({ ...row }));
const copy = { ...obj };
console.log(Object.keys(obj).join(), JSON.stringify(Object.entries(obj)), Object.keys(copy).join(), copy[0], copy[1], copy[2]);
