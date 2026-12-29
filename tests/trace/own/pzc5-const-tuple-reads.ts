// A module-level `as const` tuple that is never written is read without re-validating its elements; a tuple stored
// where an alias could write it keeps the checks. The results are the same either way.
const handlerNames = ["onTap", "onDoubleTap", "onLongPress", "onClick", "onDoubleClick", "onContextMenu", "onFocusIn", "onFocusOut",
  "onPointerDown", "onPointerMove", "onPointerUp", "onKeyDown", "onKeyUp", "onFocus", "onBlur", "onWheel"] as const;
type HandlerName = (typeof handlerNames)[number];
type Handlers = Partial<Record<HandlerName, number>>;
function total(h: Handlers): number {
  let n = 0;
  for (const name of handlerNames) {
    const v = h[name];
    if (v !== undefined) n += v;
  }
  return n;
}
function names(h: Handlers): string {
  const out: string[] = [];
  for (let i = 0; i < handlerNames.length; i++) if (h[handlerNames[i]!] !== undefined) out.push(handlerNames[i]!);
  return out.join(",");
}
const sample: Handlers = { onTap: 1, onBlur: 4, onWheel: 10 };
for (let round = 0; round < 3; round++) console.log(total(sample), names(sample));
console.log(handlerNames.length, handlerNames[0], handlerNames[15]);
// stored where an alias could write it: not frozen
const sizes = [1, 2, 3] as const;
const kept: (readonly number[])[] = [];
kept.push(sizes);
let sum = 0;
for (const s of sizes) sum += s;
console.log(sizes.length, sum, kept[0]!.length);
// passed to a call that only reads it
const tags = ["a", "b", "c", "d"] as const;
function joinAll(xs: readonly string[]): string { return xs.join("+"); }
console.log(joinAll(tags), tags.indexOf("c"));
