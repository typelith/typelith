// What a class value has under a name: its own static, then the name and length of every function, then the statics of its parents.
export {};
class Setter { static set name(v: unknown) {} static set length(v: unknown) {} static set only(v: unknown) {} set item(v: unknown) {} }
class BelowSetter extends Setter { constructor(a: number, b: number) { super(); void a; void b; } }
class Field { static name = "field"; static length = "long"; static only = 1; }
class BelowField extends Field {}
class Getter { static get name(): string { return "getter"; } static get only(): number { return 2; } }
class BelowGetter extends Getter {}
class Method { static name(): string { return "method"; } static only(): number { return 3; } }
class BelowMethod extends Method {}
type Named = { name: unknown; length: unknown; only: unknown };
const text = (v: unknown): string => typeof v === "function" ? "function" : String(v);
const attempt = (f: () => unknown): string => { try { return text(f()); } catch (e) { return (e as Error).name; } };
for (const c of [Setter, BelowSetter, Field, BelowField, Getter, BelowGetter, Method, BelowMethod] as unknown[]) {
  const o = c as Named;
  console.log(text(o.name), text(o.length), text(o.only), "only" in (c as object), "name" in (c as object), "other" in (c as object),
    attempt(() => (c as { name(): unknown }).name()), attempt(() => (c as { only(): unknown }).only()));
}
console.log(text(BelowField.name), text(BelowGetter.name), BelowField.only, BelowGetter.only, BelowMethod.only());
const item: unknown = new Setter();
console.log("item" in (item as object), (item as { item: unknown }).item, "only" in (item as object));
// a class value cannot replace its own name, even where a parent has a setter or a field
for (const c of [BelowSetter, BelowField, BelowGetter] as unknown[]) console.log(attempt(() => { (c as Named).name = "new"; return "written"; }), text((c as Named).name));
console.log(attempt(() => { Field.name = "new"; return Field.name; }), BelowField.name, attempt(() => { BelowField.name = "below"; return BelowField.name; }));
function plain(a: number): number { return a; }
for (const f of [plain, (): void => {}] as unknown[]) console.log(attempt(() => { (f as Named).name = "new"; return "written"; }), attempt(() => { (f as Named).length = 5; return "written"; }), text((f as Named).name), text((f as Named).length));
// by a key that only the run knows
const key = (k: string): string => k.split("").join("");
type Loose = Record<string, unknown>;
for (const c of [BelowSetter, BelowField, plain] as unknown[]) for (const k of [key("name"), key("length")]) console.log(attempt(() => { (c as Loose)[k] = "new"; return "written"; }), text((c as Named).name));
