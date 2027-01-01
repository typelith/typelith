// What is left under a name once the own property is deleted: the method of the class, else the one of Object.prototype. The same by the type of the
// object, by an open type, by a call and by `in`.
export {};
class Base { valueOf?(): string { return "base"; } tag?(): string { return "tag"; } own?(): number { return 1; } }
class Derived extends Base { override valueOf?: () => string = () => "field"; override tag?: () => string = () => "field"; }
class Other extends Base { override tag?: () => string = () => "other"; override own?(): number { return 2; } }
class Third extends Other { override own?: () => number = () => 3; }
class Named { valueOf?: unknown = 1; plain?: number = 2; }
class Typed { toString?: () => string = () => "typed"; }
type V = { valueOf: unknown; tag: unknown; own: unknown };
type F = { valueOf(): unknown; tag(): unknown; own(): unknown };
const show = (v: unknown): string => typeof v === "function" ? "function" : typeof v === "object" ? "object" : String(v);
const attempt = (f: () => unknown): string => { try { return show(f()); } catch (e) { return (e as Error).name; } };
function look(what: string, o: unknown): void {
  const v = o as V, f = o as F;
  console.log(what, attempt(() => v.valueOf), attempt(() => f.valueOf()), attempt(() => v.tag), attempt(() => f.tag()), attempt(() => v.own), attempt(() => f.own()), "tag" in (o as object), "own" in (o as object));
}
const derived = new Derived(), other = new Other(), third = new Third(), named = new Named(), typed = new Typed();
const literal: { a: number; valueOf?: unknown; toString?: () => string } = { a: 1, valueOf: 2, toString: () => "literal" };
for (const [what, o] of [["derived", derived], ["other", other], ["third", third], ["named", named], ["literal", literal]] as [string, unknown][]) look(what, o);
delete derived.valueOf; delete derived.tag; delete other.tag; delete third.tag; delete third.own; delete named.valueOf; delete named.plain; delete typed.toString; delete literal.valueOf; delete literal.toString;
for (const [what, o] of [["derived", derived], ["other", other], ["third", third], ["named", named], ["literal", literal]] as [string, unknown][]) look(what, o);
console.log(show(derived.valueOf), derived.valueOf!(), derived.tag!(), other.tag!(), third.tag!(), third.own!(), show(named.valueOf), named.plain, show(typed.toString), typed.toString!(), show(literal.valueOf), literal.toString!());
const local = new Derived(); delete local.tag; console.log(local.tag!(), local.valueOf!());
derived.valueOf = () => "again"; named.valueOf = 5; literal.valueOf = 6; typed.toString = () => "again";
look("derived", derived); look("named", named); console.log(derived.valueOf(), named.valueOf, literal.valueOf, typed.toString(), String(typed));
