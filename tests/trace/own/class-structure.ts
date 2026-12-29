// (review fix lane): a class is structurally its public data, accessor and method members: a `declare` field, a
// getter / setter pair and a getter-only accessor count, private / protected / #private members do not.
class Store {
  #hidden = 1;
  private p = 2;
  protected q = 3;
  declare tag: string;
  stored = 10;
  get count(): number { return this.stored + this.#hidden; }
  set count(v: number) { this.stored = v - this.p - this.q; }
  get label(): string { return "store"; }
  bump(n: number): number { return (this.count += n); }
}
const s = new Store();
s.tag = "t";
const shape: { count: number; readonly label: string; tag: string; bump(n: number): number } = s;
console.log(shape.count, shape.label, shape.tag, shape.bump(1), s.stored);
const view: Pick<Store, "count" | "label"> = s;
console.log(view.count, view.label);
console.log(Object.keys(s).join(","));

class AppError extends Error {
  declare code: string;
  constructor(message: string) { super(message); this.code = "E_APP"; }
}
const err = new AppError("boom");
const asShape: { message: string; name: string; code: string } = err;
console.log(asShape.message, asShape.name, asShape.code);
console.log(Object.keys(err).join(","), "message" in err, err instanceof Error);
