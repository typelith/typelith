// number | undefined values, optional parameters and optional fields.
function lookup(xs: number[], i: number): number | undefined {
  return i >= 0 && i < xs.length ? xs[i] : undefined;
}
const xs = [10, 0, -3];
for (let i = -1; i <= 3; i++) {
  const v = lookup(xs, i);
  console.log(i, v, v === undefined, v !== undefined ? v * 2 : "none");
}
function area(w: number, h?: number): number {
  if (h === undefined) return w * w;
  return w * h;
}
console.log(area(3), area(3, 4), area(2, undefined));
interface Opts {
  name: string;
  size?: number;
  tags?: string[];
}
function show(o: Opts): string {
  const size = o.size === undefined ? "default" : String(o.size);
  const tags = o.tags === undefined ? 0 : o.tags.length;
  return `${o.name} size=${size} tags=${tags}`;
}
console.log(show({ name: "a" }));
console.log(show({ name: "b", size: 0 }));
console.log(show({ name: "c", size: 5, tags: ["x", "y"] }));
let maybe: number | undefined;
console.log(maybe);
maybe = 7;
console.log(maybe + 1);
