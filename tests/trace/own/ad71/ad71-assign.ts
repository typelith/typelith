class Target {
  declare b: number;
  n = 0;
  set x(v: number) { console.log("set", v); this.n = v; }
}
class Source {
  b = 2;
  x = 4;
  get proto(): number { console.log("unexpected"); return 0; }
}
const target = new Target();
const source: { b: number } = new Source();
Object.assign(target, source);
console.log(target.n, Object.keys(target).join(","), Reflect.get<number>(target, "b"), "proto" in target);
export {};
