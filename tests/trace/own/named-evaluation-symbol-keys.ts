// NamedEvaluation under a well-known symbol key names the function or class `[Symbol.<name>]`, as in V8 (the
// compiler resolves symbol-keyed members of object literals; class fields keyed by a symbol are TSS1055).
type Ctor = new () => object;
const o = {
  [Symbol.iterator]: (): number => 1,
  [Symbol.asyncIterator]: class {},
  [Symbol.dispose]: (): number => 2,
  [Symbol.asyncDispose]: (): Ctor => class {},
};
console.log(o[Symbol.iterator].name, o[Symbol.asyncIterator].name);
console.log(o[Symbol.dispose].name, o[Symbol.asyncDispose].name);
