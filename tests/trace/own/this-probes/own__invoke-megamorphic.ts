// The dynamic-`this` probes split out of invoke-megamorphic.ts (a function expression with a `this` parameter);
const plain = [
  function (this: unknown, a: number, b: number): string { return "plain " + (a * b); },
];
console.log(plain[0]!(2, 3));
export {};
