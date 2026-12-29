// User brand types: a primitive intersected with object types that only add brand
// members is that primitive at run time — represented, stored and checked as it, the brand erased. Covers `unique symbol`
// and string brand keys, literal-union brands, nested brands that do not collapse to never, `string & {}`, members the
// primitive has, brands in containers / classes / generics, and the checked conversion from `unknown`.
declare const BRAND: unique symbol;
type Brand<T, Names extends object> = T & { readonly [BRAND]: Names };

type NodeId = Brand<number, { readonly NodeId: true }>;
type ExprId = Brand<NodeId, { readonly ExprId: true }>;
type StrId = Brand<number, { readonly StrId: true }>;
type Path = string & { readonly __path: true };
type Dir = ("up" | "down") & { readonly __dir: unique symbol };
type Plain = string & {};
type Sized = string & { readonly length: number };
type Flag = boolean & { readonly __flag: true };

const asNode = (n: number): NodeId => n as NodeId;
const asExpr = (n: NodeId): ExprId => n as ExprId;
const asStr = (n: number): StrId => n as StrId;
const asPath = (s: string): Path => s as Path;

const e = asExpr(asNode(7));
const n: NodeId = e; // an ExprId is a NodeId
const s = asStr(3);
console.log(e, n + 1, s * 2, e === n, (e as number) < 10, e.toFixed(2), typeof e);

const p = asPath("/usr/lib");
console.log(p, p.length, p.toUpperCase(), p.split("/").length, `${p}/x`, typeof p);

const d: Dir = "up" as Dir;
const flip = (x: Dir): Dir => (x === "up" ? "down" : "up") as Dir;
console.log(d, flip(d), flip(flip(d)));

const plain: Plain = "plain";
const sized: Sized = "sized";
console.log(plain + "!", sized.length, sized.charAt(0));

const f = true as Flag;
console.log(f, !f, f && "yes");

// containers, classes and generics carry the brand statically only
const ids: NodeId[] = [asNode(1), asNode(2), asNode(3)];
const total = ids.reduce((a, b) => a + b, 0);
const names = new Map<StrId, string>([[asStr(1), "one"], [asStr(2), "two"]]);
console.log(total, ids.map((x) => x * 10).join(","), names.get(asStr(2)), names.has(asStr(9)));

class Table {
  readonly byId: Record<string, Path> = {};
  next: NodeId = asNode(0);
  add(path: Path): NodeId {
    this.next = asNode(this.next + 1);
    this.byId[String(this.next)] = path;
    return this.next;
  }
}
const t = new Table();
const a = t.add(asPath("/a"));
const b = t.add(asPath("/b"));
console.log(a, b, t.byId[String(b)], Object.keys(t.byId).join(","));

function first<T>(xs: readonly T[]): T | undefined {
  return xs[0];
}
const firstId = first(ids);
console.log(firstId, first<Path>([p]), first<StrId>([]));

function maxId(xs: readonly NodeId[]): NodeId {
  let m = xs[0]!;
  for (const x of xs) if (x > m) m = x;
  return m;
}
console.log(maxId(ids), maxId([asNode(4), asExpr(asNode(9)), asNode(2)]));

// from unknown: the conversion is the primitive's (the brand has no runtime part)
function fromUnknown(v: unknown): StrId {
  return v as StrId;
}
console.log(fromUnknown(5) + 1);
const boxed: unknown = asPath("/boxed");
console.log((boxed as Path).length);
