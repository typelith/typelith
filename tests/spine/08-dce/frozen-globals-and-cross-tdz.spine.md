# DCE & Globals: Cross-Module Frozen Constant Array & Early-TDZ Pruning

```ts
// @proves: m2-frozen-globals + m3-gvn-fold prove never-mutated module-level constant tuple arrays across modules so element unboxing needs zero runtime convert.check, and releaseLowering drops unneeded early-entry TDZ checks.
// @file: table.ts
export const WEIGHTS = [10, 20, 40, 80] as const;
export const BASE_OFFSET = 5;
// @file: main.ts
// @fn: readFixedWeight
// @mir-forbid: tdz.check
// @mir-forbid: convert.check
// @mir-require: !checked

import { WEIGHTS, BASE_OFFSET } from "./table.js";

export function readFixedWeight(): number {
  return (WEIGHTS[2] + BASE_OFFSET) | 0;
}
```
