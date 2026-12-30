# Lapis Macro: Declaring-Class @tracked, @cached & @batched Signal Lowering

```ts
// @proves: lapis-compiler lowers @tracked accessor, @cached getter, and @batched method decorators on the declaring class into $storage backing fields and batch() closures with zero call-site rewrites and zero TK_DECORATOR nodes in HIR.
// @macro: lapis
// @tir-require: TK_DECORATOR
// @hir-forbid: TK_DECORATOR
// @mir-require: count$storage
// @mir-require: doubled$storage
// @mir-require: @lapisui/core:src/signals/core.ts#batch

import { tracked, cached, batched } from "@lapisui/core/signals";

export class CounterStore {
  @tracked accessor count: number = 1;
  @cached get doubled(): number {
    return this.count * 2;
  }
  @batched addPair(a: number, b: number): number {
    this.count += a;
    this.count += b;
    return this.doubled;
  }
}

export function stepStore(s: CounterStore): number {
  return s.addPair(3, 4);
}
```
