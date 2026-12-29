# Whole-Program DCE: Minimal Module Pulls Zero Heavy Stdlib Subsystems

```ts
// @proves: Whole-program reachability pruning keeps a minimal arithmetic module completely free of RegExp, Intl, JSON, and Promise runtime symbols.
// @fn: add
// @ll-scope: program
// @ll-forbid: lithrt_regex_
// @ll-forbid: lithrt_json_
// @ll-forbid: source_filename = "std:src/async/promise.ts"
// @ll-forbid: source_filename = "std:src/intl

export function add(a: number, b: number): number {
  return a + b;
}
```
