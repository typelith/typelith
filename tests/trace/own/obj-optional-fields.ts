// Optional fields: reading, writing, checking presence via undefined.
interface Item {
  id: number;
  label?: string;
  price?: number;
}
const items: Item[] = [{ id: 1 }, { id: 2, label: "two" }, { id: 3, price: 0 }, { id: 4, label: "four", price: 9.5 }];
for (const it of items) {
  const label = it.label ?? "(none)";
  const price = it.price !== undefined ? it.price.toFixed(2) : "n/a";
  console.log(it.id, label, price, it.label === undefined, it.price === undefined);
}
const first = items[0]!;
first.label = "one";
console.log(first.label);
interface WithOpt {
  opt?: number;
}
const w: WithOpt = {};
w.opt = 5;
console.log(w.opt);
