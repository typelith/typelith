# Dispatch & Classes: Inheritance, Super, #Private Members & Open Poly

```ts
// @proves: t6-classes lowers static blocks, #private fields/methods, getters and super calls into nominal class slots, while open interface calls lower through m4-lower-open-poly IC tables.
// @hir-forbid: TK_CLASS_DECL
// @hir-forbid: TK_PRIVATE_NAME
// @hir-forbid: TK_SUPER_PROP
// @mir-require: @"demo:main.ts#Base", "base"
// @mir-require: @"demo:main.ts#Meter", "#secret"
// @mir-require: /get\.table [^\n]*"measure"/
// @ll-scope: unit
// @ll-require: @"lith_pget.

interface Measurable {
  measure(scale: number): number;
}

class Base {
  static seed = 0;
  static { Base.seed = 10; }
  constructor(public base: number) {}
  step(x: number): number { return this.base + x + Base.seed; }
}

export class Meter extends Base implements Measurable {
  #secret: number;
  constructor(base: number, secret: number) {
    super(base);
    this.#secret = secret;
  }
  get current(): number { return this.#secret; }
  #boost(v: number): number { return v + this.#secret; }
  measure(scale: number): number {
    return this.#boost(super.step(scale));
  }
}

export function runOpen(m: Measurable, k: number): number {
  return m.measure(k);
}
```
