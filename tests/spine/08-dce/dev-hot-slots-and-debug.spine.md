# Dev Pipeline: Hot-Reload Function Slots & Debug Line Tables

```ts
// @proves: dev mode (lowerProgramDev + lineTables) emits indirect hot-reloadable lith_fslot dispatch slots and DWARF !dbg metadata in LLVM IR.
// @mode: dev
// @ll-scope: unit
// @ll-require: lith_fslot
// @ll-require: !dbg

function helper(n: number): number {
  return n + 1;
}

export function devEntry(x: number): number {
  return helper(x) * 2;
}
```
