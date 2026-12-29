// The dynamic-`this` probes split out of reflect.ts (Reflect.apply of a function with a `this` parameter);
function tryIt(label: string, f: () => unknown): void {
  try {
    console.log(label, f());
  } catch (e) {
    console.log(label, "threw", (e as Error).name);
  }
}
tryIt("apply this", () => Reflect.apply<number>(function (this: { k: number }, d: number): number { return this.k + d; }, { k: 10 }, [5]));
export {};
