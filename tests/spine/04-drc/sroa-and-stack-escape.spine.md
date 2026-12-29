# DRC & Escape Analysis: Object/Tuple SROA and Stack Allocation Reuse

```ts
// @proves: m2-escape + m3-sroa-object + m3-sroa-array scalar-replace non-escaping objects and tuples so zero heap object allocations remain in the hot function.
// @fn: dotPair
// @fates: true
// @mir-forbid: obj.new
// @mir-forbid: arr.new
// @mir-forbid: class.new
// @mir-forbid: alloc.stack
// @ll-forbid: lithrt_gc_alloc

class Vec2 {
  constructor(public x: number, public y: number) {}
}

export function dotPair(ax: number, ay: number, bx: number, by: number): number {
  const a = new Vec2(ax, ay);
  const b = { x: bx, y: by };
  const tuple: [number, number] = [a.x * b.x, a.y * b.y];
  return tuple[0] + tuple[1];
}
```
