# Object & Dispatch: Nominal Class Monomorphic Slot Access & Direct Call

```ts
// @proves: Nominal final class field reads and method calls emit direct GEP slot loads and direct function calls without dynamic dispatch tables.
// @fn: step
// @ll-require: getelementptr
// @ll-forbid: @"lith_pget.
// @ll-forbid: @"lith_pset.
// @ll-forbid: @"lith_ds.

export class Point {
  x: number;
  y: number;
  constructor(x: number, y: number) { this.x = x; this.y = y; }
  norm2(): number { return this.x * this.x + this.y * this.y; }
}

export function step(p: Point): number {
  p.x = p.x + 1;
  return p.norm2();
}
```
