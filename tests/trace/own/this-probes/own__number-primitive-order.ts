// The dynamic-`this` probes split out of number-primitive-order.ts (getters returning functions with a `this` parameter);
class NumericValue {
  get valueOf(): () => unknown {
    console.log("get valueOf");
    return function(this: unknown): unknown { console.log("call valueOf"); return 7; };
  }
  get toString(): () => string {
    console.log("unexpected toString");
    return function(): string { return "9"; };
  }
}
console.log(Number(new NumericValue()));
export {};
