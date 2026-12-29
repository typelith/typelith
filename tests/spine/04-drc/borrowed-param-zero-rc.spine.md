# Memory & DRC: Borrowed Parameter Zero Retain/Release

```ts
// @proves: Read-only non-escaping class parameters use borrowed convention in M4 DRC with zero retain/release traffic inside the callee.
// @fn: readLen
// @mir-forbid: rc.inc
// @mir-forbid: rc.dec
// @ll-forbid: lithrt_gc_

export class Box {
  readonly count: number;
  constructor(count: number) { this.count = count; }
}

export function readLen(a: Box, b: Box): number {
  return a.count + b.count;
}
```
