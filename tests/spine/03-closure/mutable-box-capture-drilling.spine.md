# Closures & Captures: Mutable Box Capture, Rest Args & Capture Drilling

```ts
// @proves: t6-capture-analyze + t6-closures allocate mutable shared let captures in boxes and pack ...rest parameters, while m3-drill-captures drills read-only outer captures.
// @fn: accumulate
// @mir-require: box.new
// @mir-require: /closure\.make [^\n]*makeAccumulator/

export function makeAccumulator(factor: number) {
  let total = 0;
  const addAll = (...nums: number[]): number => {
    for (let i = 0; i < nums.length; i++) {
      total += nums[i]! * factor;
    }
    return total;
  };
  const peek = (): number => total;
  return { addAll, peek };
}

export function accumulate(a: number, b: number): number {
  const acc = makeAccumulator(3);
  acc.addAll(a, b);
  return acc.peek();
}
```
