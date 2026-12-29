// The dynamic-`this` probes split out of typedarray-from-of.ts (a this-typed mapfn with a thisArg);
const show = (v: Uint8Array | Int8Array): string => `${v instanceof Int8Array ? "i8" : "u8"} ${v.length}:${[...v].join(",")}`;
const ctx = { base: 100 };
console.log(show(Int8Array.from([1, 2], function (this: { base: number }, v: number, k: number): number { return this.base + v * 10 + k; }, ctx)));
export {};
