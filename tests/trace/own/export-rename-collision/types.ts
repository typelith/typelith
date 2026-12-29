// type exports swapped; a class is both type and value, and generic arguments and field types must follow the right declaration.
interface P { readonly p: number }
interface Q { readonly q: string }
export type { Q as P, P as Q };

class Box<T> {
  readonly v: T;
  constructor(v: T) { this.v = v; }
  get(): string { return "box " + String(this.v); }
}
class Crate<T> {
  readonly items: T[];
  constructor(v: T) { this.items = [v, v]; }
  get(): string { return "crate " + this.items.join("+"); }
}
export { Box as Crate, Crate as Box };
