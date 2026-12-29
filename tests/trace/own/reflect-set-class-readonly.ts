// Reflect.set answers false where there is no writable slot — a class instance's getter-only accessor, a frozen instance, a class
// value's getter-only static — for a literal key and a computed key alike (lithrt_object_read_only), as Node does.
class Box {
  n = 1;
  get g(): number { return this.n * 10; }
  static get sg(): number { return 2; }
}
const box: unknown = new Box();
const g = ["g"].join("");
console.log(Reflect.set(box, "g", 5), Reflect.set(box, g, 5), (box as Box).g);
const frozen: unknown = Object.freeze(new Box());
console.log(Reflect.set(frozen, "n", 2), Reflect.set(frozen, ["n"].join(""), 2), (frozen as Box).n);
const cls: unknown = Box;
console.log(Reflect.set(cls, "sg", 3), Reflect.set(cls, ["s", "g"].join(""), 3), Box.sg);
