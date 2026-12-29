function make(s: { a: number }) {
  return { ...s, getA() { return this.a; } };
}
const wide = { a: 1, b: 2 };
const o = make(wide);
console.log(Object.keys(o).join(","), o.getA(), Reflect.get<number>(o, "b"));
const source = { get a() { console.log("read"); return wide.a; } };
const copy = { ...source, after: (wide.a = 99), get value(): number { return this.a; } };
console.log(Object.keys(copy).join(","), copy.value, copy.after);
export {};
