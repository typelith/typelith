// A JSON file is a module with its data as the default export: one mutable object, as Node has it.
import data from "./data.json" with { type: "json" };
import list from "./list.json" with { type: "json" };
import word from "./word.json" with { type: "json" };
import type shape from "./data.json";
import { count, sameAs } from "./other.js";
import { again } from "./reexport.js";

const later = await import("./data.json", { with: { type: "json" } });
console.log(data);
console.log(Object.keys(data).join(), JSON.stringify(data));
for (const item of data.list) console.log(Object.keys(item).join(), item.a, item.b, item.z);
console.log(data.none, data.empty.length, data["__proto__"], data.nested.deeper.deepest[0], word.toUpperCase());
console.log(sameAs(data), sameAs(later.default), again === data, list);
data.a = 41;
data.list.push({ z: "new" });
again.a += 1;
list.sort();
console.log(count(), later.default.a, data.list.length, list);
const copy: typeof shape.name = data.name;
console.log(copy);
