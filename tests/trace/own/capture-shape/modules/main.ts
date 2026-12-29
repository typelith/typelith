// Closures created in one module (for literal captures), stored and invoked in another.
import { flush, later, type Item } from "./queue.js";
function Row(p: Item): void {
  later(() => (p.title ?? "untitled") + ("count" in p ? " x" + String(p.count) : ""));
}
Row({ title: "a" });
Row({ title: "b", count: 2 });
Row({ count: 3 });
for (const line of flush()) console.log(line);
