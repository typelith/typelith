// A dynamic key forwarded through a #private method keeps every member (the argument offset past the receiver is right).
// The accessors sit on an object literal: a class's non-@reflect accessor is not readable through a computed key.
const vault = {
  n: 2,
  get alpha(): number { return this.n + 1; },
  get beta(): number { return this.n + 2; },
};
class Reader {
  #read(box: object, k: string): unknown { return Reflect.get<unknown>(box, k); }
  private pick(fallback: string, box: object, k: string): string { return fallback + String(Reflect.get<unknown>(box, k)); }
  run(v: object, k: string): string { return String(this.#read(v, k)) + "/" + this.pick("none", v, k); }
}
const keys = ["alpha", "beta"];
console.log(new Reader().run(vault, keys[keys.length - 1]!));
