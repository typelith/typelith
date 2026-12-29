// three.js (Euler.setFromQuaternion → setFromRotationMatrix): an optional parameter forwards `T | undefined` unchanged to a parameter with a default.
// When release's m3-specialize-access turned monomorphic method dispatch into a direct call, it inserted convert.check on the argument by the declared type T and undefined was rejected
// (TypeError: value does not match its declared type); an optional parameter of the direct entry accepts undefined, and the callee writes the default back.
type Order = "XYZ" | "YXZ";
class Box {
  w: number;
  constructor(w: number) { this.w = w; }
}
class Euler {
  order: Order = "XYZ";
  n = 0;
  setFromMatrix(m: number, order: Order = this.order, update: boolean = true): Euler {
    this.order = order;
    if (update === true) this.n += m;
    return this;
  }
  setFromQuaternion(m: number, order?: Order, update?: boolean): Euler { return this.setFromMatrix(m, order, update); }
  fit(box?: Box): number { return box === undefined ? -1 : box.w; }
  fitFrom(box: Box | undefined): number { return this.fit(box); }
}
const e = new Euler();
e.setFromQuaternion(1, undefined, false);
console.log(e.order, e.n);
e.setFromQuaternion(2);
console.log(e.order, e.n);
e.setFromQuaternion(3, "YXZ");
console.log(e.order, e.n);
const later = (): Euler => e.setFromQuaternion(4, undefined, true);
console.log(later().order, e.n, e.fitFrom(undefined), e.fitFrom(new Box(7)));
