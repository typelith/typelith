// @deviation: #75 — a property name written as a literal that begins with `@` and U+0001 or U+0002 is refused (TSS8001); Node takes it as any other name.
const map = new Map([[1, 2]]);
(map as unknown as Record<string, unknown>)["@\x02table"] = "mine";
const o = { "@\x01iterator": 1 };
console.log(map.get(1), Object.keys(o).length);
