// Members named by a well-known symbol are printed after the others.
console.log({ m: 1, [Symbol.iterator](): number { return 1; } });
console.log({ [Symbol.asyncIterator]: 3, z: 1 }, { get [Symbol.iterator](): number { return 1; } });
class S {
  x = 1;
  [Symbol.toPrimitive] = 5;
  [Symbol.iterator](): number { return 1; }
}
console.log(new S(), { a: { b: { c: { [Symbol.toPrimitive]: 1 } } } }, { "@@iterator": 1, "Symbol(Symbol.iterator)": 2 });
