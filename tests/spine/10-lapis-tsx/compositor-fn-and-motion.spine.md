# Lapis Macro: Compositor Function Bytecode (CFN), Keyframes & cls/styleOf

```ts
// @proves: lapis-compiler compiles compositorFn arithmetic/trig graphs into static CFN bytecode number arrays at compile time, pre-hashes styleOf/cls utility classes, and registers keyframes IDs.
// @macro: lapis
// @hir-require: HK_ARRAY_LIT
// @hir-require: classStyle

import { cls, styleOf, keyframes, motionValue, derive, compositorFn } from "@lapisui/core";

const fadeAnim = keyframes({
  from: { opacity: 0 },
  to: { opacity: 1 },
});

const clampScale = compositorFn((x: number, limit: number) =>
  Math.min(Math.sin(x) + Math.abs(x) * 2 + 1, limit),
);

export function computeMotion(raw: number, active: boolean): number {
  const mv = motionValue(raw);
  const lim = motionValue(100);
  const out = derive([mv, lim], clampScale);
  const c = cls("p-2 flex", active && "opacity-100");
  const sid = styleOf("p-2");
  return out.out + out.irLen + sid + (Array.isArray(c) ? c.length : 1) + fadeAnim;
}
```
