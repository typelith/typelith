// Checker diagnostics remain visible on these operations.
const show = (v: Uint8Array | Int8Array): string => `${v instanceof Int8Array ? "i8" : "u8"} ${v.length}:${[...v].join(",")}`;
// a subclass overriding @@iterator is iterated through the override
class Doubled extends Uint8Array {
  // @ts-ignore: a getter in place of the method exercises GetMethod
  override get [Symbol.iterator](): () => Iterator<number> {
    console.log("get override");
    const self = this;
    return function (): Iterator<number> {
      let i = 0;
      return { next: (): IteratorResult<number> => (i < self.length ? { done: false, value: self[i++]! * 2 } : { done: true, value: undefined }) };
    };
  }
}
console.log(show(Uint8Array.from(new Doubled([1, 2, 3]))));
