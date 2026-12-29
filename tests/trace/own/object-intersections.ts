// Closed object-type intersections: an intersection of interfaces / anonymous object
// types / instantiated aliases is one merged structural object type (the checker's own member resolution). Covers
// props composition, instantiated generic aliases, optional and readonly members, methods from either side, unions of
// intersections (the `k?: never` idiom), class instances flowing into an intersection, spreads and key order.
interface Named {
  readonly name: string;
  label?: string;
}
interface Sized {
  width: number;
  height: number;
  area(): number;
}
type Box = Named & Sized;

function describe(b: Box): string {
  return `${b.name}${b.label === undefined ? "" : "(" + b.label + ")"} ${b.width}x${b.height}=${b.area()}`;
}

const box: Box = { name: "a", width: 2, height: 3, area() { return 6; } };
console.log(describe(box), Object.keys(box).join(","));
box.width = 5;
console.log(box.width, box.label, describe({ name: "b", label: "L", width: 1, height: 1, area: () => 1 }));

// a class implementing both members flows into the intersection
class Panel implements Named, Sized {
  readonly name = "panel";
  width = 4;
  height = 5;
  area(): number { return this.width * this.height; }
}
console.log(describe(new Panel()));

// instantiated generic aliases
type WithId<T> = T & { readonly id: number };
type User = WithId<{ name: string; admin: boolean }>;
const users: User[] = [{ id: 1, name: "ann", admin: true }, { id: 2, name: "bob", admin: false }];
console.log(users.filter((u) => u.admin).map((u) => `${u.id}:${u.name}`).join(";"), users.length);

function withId(value: { x: number; y: number }, id: number): WithId<{ x: number; y: number }> {
  return { ...value, id };
}
const tagged = withId({ x: 1, y: 2 }, 9);
console.log(tagged.id, tagged.x + tagged.y, Object.keys(tagged).join(","));

// three members, optional on every side, spreads
type Common = { readonly kind: string; note?: string };
type Pos = { x: number; y: number };
type Style = { color?: string; note?: string };
type Shape = Common & Pos & Style;
const base: Common = { kind: "dot" };
const pos: Pos = { x: 3, y: 4 };
const shape: Shape = { ...base, ...pos, color: "red" };
console.log(shape.kind, shape.x * shape.y, shape.color, shape.note, Object.keys(shape).join(","));
const moved: Shape = { ...shape, x: shape.x + 1, note: "moved" };
console.log(moved.x, moved.note, shape.x);

// a union of intersections: the size / estimate idiom with `?: never`
type ListBase = { readonly items: readonly string[] };
type ListProps = ListBase & ({ size: number; estimate?: never } | { size?: never; estimate: (i: number) => number });
function totalHeight(p: ListProps): number {
  if (p.size !== undefined) return p.size * p.items.length;
  let h = 0;
  for (let i = 0; i < p.items.length; i++) h += p.estimate(i);
  return h;
}
console.log(totalHeight({ items: ["a", "b", "c"], size: 10 }), totalHeight({ items: ["a", "b"], estimate: (i) => i + 1 }));

// function members from both sides, called through the merged type
type Handlers = { onA: (n: number) => string } & { onB: (s: string) => number };
const h: Handlers = { onA: (n) => "A" + n, onB: (s) => s.length };
console.log(h.onA(1), h.onB("four"));
