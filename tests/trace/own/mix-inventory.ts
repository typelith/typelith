// An inventory system mixing interfaces, generics, maps, closures and string formatting.
interface Product {
  sku: string;
  name: string;
  price: number;
  qty: number;
  category: string;
}
type Filter<T> = (x: T) => boolean;
function and<T>(...fs: Filter<T>[]): Filter<T> {
  return (x) => fs.every((f) => f(x));
}
function not<T>(f: Filter<T>): Filter<T> {
  return (x) => !f(x);
}
class Inventory {
  private items = new Map<string, Product>();
  private listeners: ((ev: string) => void)[] = [];
  subscribe(l: (ev: string) => void): void {
    this.listeners.push(l);
  }
  private emit(ev: string): void {
    for (const l of this.listeners) l(ev);
  }
  add(p: Product): void {
    const cur = this.items.get(p.sku);
    if (cur !== undefined) {
      cur.qty += p.qty;
      this.emit(`restock ${p.sku} +${p.qty}`);
    } else {
      this.items.set(p.sku, { sku: p.sku, name: p.name, price: p.price, qty: p.qty, category: p.category });
      this.emit(`new ${p.sku}`);
    }
  }
  sell(sku: string, n: number): number {
    const p = this.items.get(sku);
    if (p === undefined) throw new Error(`unknown sku ${sku}`);
    const sold = Math.min(n, p.qty);
    p.qty -= sold;
    if (p.qty === 0) this.emit(`out-of-stock ${sku}`);
    return sold * p.price;
  }
  query(f: Filter<Product>): Product[] {
    const out: Product[] = [];
    for (const p of this.items.values()) if (f(p)) out.push(p);
    return out.sort((a, b) => (a.sku < b.sku ? -1 : 1));
  }
  value(): number {
    let v = 0;
    this.items.forEach((p) => {
      v += p.price * p.qty;
    });
    return v;
  }
  byCategory(): Map<string, number> {
    const m = new Map<string, number>();
    for (const p of this.items.values()) m.set(p.category, (m.get(p.category) ?? 0) + p.qty);
    return m;
  }
}
const inv = new Inventory();
const events: string[] = [];
inv.subscribe((e) => events.push(e));
inv.subscribe((e) => {
  if (e.startsWith("out")) console.log("ALERT", e);
});
inv.add({ sku: "A1", name: "apple", price: 0.5, qty: 100, category: "fruit" });
inv.add({ sku: "B2", name: "bread", price: 2.25, qty: 10, category: "bakery" });
inv.add({ sku: "C3", name: "cheese", price: 7.8, qty: 4, category: "dairy" });
inv.add({ sku: "A2", name: "apricot", price: 1.1, qty: 0, category: "fruit" });
inv.add({ sku: "A1", name: "apple", price: 0.5, qty: 20, category: "fruit" });
let revenue = 0;
revenue += inv.sell("A1", 30);
revenue += inv.sell("C3", 10);
revenue += inv.sell("B2", 3);
try {
  inv.sell("Z9", 1);
} catch (e) {
  console.log(e instanceof Error ? e.message : "?");
}
console.log(revenue.toFixed(2), inv.value().toFixed(2));
const inStock: Filter<Product> = (p) => p.qty > 0;
const fruit: Filter<Product> = (p) => p.category === "fruit";
console.log(inv.query(and(inStock, fruit)).map((p) => p.name).join(","));
console.log(inv.query(not(inStock)).map((p) => p.sku).join(","));
console.log(inv.query(and(inStock, not(fruit), (p) => p.price > 1)).map((p) => `${p.name}@${p.price}`).join(","));
inv.byCategory().forEach((q, c) => console.log(c.padEnd(8, "."), String(q).padStart(4)));
console.log(events.join(" | "));
