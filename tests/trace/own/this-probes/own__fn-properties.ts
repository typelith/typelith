// The dynamic-`this` probes split out of fn-properties.ts (a function with a `this` parameter called with `.call`);
function withThis(this: { v: number } | void, x: number): number {
  return (this ? this.v : 0) + x;
}
withThis.tag = "thisfn";
console.log("withThis", withThis(5), withThis.call({ v: 30 }, 5), withThis.tag);
export {};
