# Dispatch & Specialization: Stdlib Overload Sub-Entries (overload-facts)

```ts
// @proves: fe/assemble/overload-facts + m3-instantiate resolve distinct stdlib overload call sites (utf8 string vs Uint8Array bytes) to distinct sigHash sub-entries without dynamic union return unboxing.
// @lib: lith
// @fn: compareOverloads
// @mir-require: lith:fs#readFileSync@<H>
// @mir-forbid: obj.new

import * as fs from "lith:fs";

export function compareOverloads(file: string): number {
  const text: string = fs.readFileSync(file, "utf8");
  const raw: Uint8Array = fs.readFileSync(file);
  return text.length + raw.byteLength;
}
```
