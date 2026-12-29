// `{ n: U[] }` and `{ n: V[] }` are one type only once U and V close, so U and V each settle to that one
// object type; the type table used to leave them as unions with a single member.
type U = { n: U[]; tag: string } | { n: V[]; tag: string };
type V = { n: U[]; tag: string } | { n: V[]; tag: string };

function size(x: U): number {
  let s = 1;
  for (const c of x.n) s += size(c);
  return s;
}

function tags(x: V): string {
  return x.tag + x.n.map(tags).join("");
}

const leaf = (tag: string): V => ({ n: [], tag });
const tree: V = { n: [leaf("b"), { n: [leaf("d")], tag: "c" }], tag: "a" };
const u: U = tree;
const back: V = u;
console.log(size(u), u.tag, u.n.length, back.n[1]?.n[0]?.tag ?? "-");
console.log(tags(tree), tags(u));
const list: U[] = [tree, leaf("z")];
console.log(list.map(size).join(","), list.map((x) => x.tag).join(""));
