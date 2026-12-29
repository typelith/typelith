// Uint8Array / Int8Array constructed from an array-like object (no @@iterator):
// LengthOfArrayLike, allocation, then Get + ToNumber per element in index order.
const show = (v: Uint8Array | Int8Array): string => `${v.length}:${[...v].join(",")}`;

const sparse: ArrayLike<number> = { length: 4, 0: 1, 2: 300 };
console.log(show(new Uint8Array(sparse)), show(new Int8Array(sparse)));
console.log(show(new Uint8Array({ length: 3 })), show(new Int8Array({ length: 0, 0: 5 })));
console.log(show(new Uint8Array({ length: 2, 0: -1, 1: 255, 2: 7 })), show(new Int8Array({ length: 2, 0: 128, 1: -129 })));
// ToLength: fractional, negative, NaN and string lengths
console.log(show(new Uint8Array({ length: 2.9, 0: 1, 1: 2 })), show(new Uint8Array({ length: -5, 0: 1 })));
console.log(show(new Uint8Array({ length: NaN, 0: 1 })), show(new Int8Array({ length: "2", 1: 9 } as unknown as ArrayLike<number>)));
// non-canonical index keys are not elements
console.log(show(new Uint8Array({ length: 3, "01": 4, "1": 5, "1.0": 6 } as unknown as ArrayLike<number>)));

// class instances: fields as elements, a length getter
class Pair {
  0 = 260;
  1 = -3;
  get length(): number { console.log("get length"); return 2; }
}
console.log(show(new Uint8Array(new Pair() as unknown as ArrayLike<number>)));

// element conversion is interleaved with reads: valueOf sees earlier writes and mutates later ones
class Holder {
  length = 3;
  0: unknown;
  1: unknown = 7;
  2: unknown = 8;
  constructor() {
    this[0] = { valueOf: (): number => { console.log("convert 0"); this[1] = 99; return 1; } };
  }
}
console.log(show(new Int8Array(new Holder() as unknown as ArrayLike<number>)));

// errors: length conversion, element conversion, too long
const sentinel = new Error("sentinel");
class BadLength { 0 = 1; get length(): number { throw sentinel; } }
try {
  new Uint8Array(new BadLength() as unknown as ArrayLike<number>);
} catch (e) { console.log("length error", e === sentinel); }
try {
  new Uint8Array({ length: 2, 0: 1, 1: { valueOf(): number { throw sentinel; } } } as unknown as ArrayLike<number>);
} catch (e) { console.log("element error", e === sentinel); }
try { new Uint8Array({ length: Infinity }); } catch (e) { console.log((e as Error).name); }

// a null / undefined @@iterator also selects the array-like path
class NoIter { length = 2; 0 = 3; 1 = 4; [Symbol.iterator]: undefined = undefined; }
console.log(show(new Uint8Array(new NoIter() as unknown as ArrayLike<number>)));

// the result owns a fresh buffer
const src = { length: 2, 0: 1, 1: 2 };
const u = new Uint8Array(src);
src[0] = 50;
console.log(show(u), u.buffer.byteLength, u.byteOffset);
