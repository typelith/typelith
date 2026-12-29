// `value.name()` on a type parameter: the static type names no member kind, so the call reaches whatever the value has.
interface Named { name(): string }
interface Maybe { name?(): string }
function call<T extends Named>(value: T): string { return value.name(); }
function twice<T extends Named>(value: T | null): string { return value ? value.name() + value.name() : "null"; }
function maybe<T extends Maybe>(value: T): string { return value.name?.() ?? "absent"; }
function attempt(run: () => string): string {
  try { return run(); } catch (e) { return e instanceof Error ? e.name : "other"; }
}

class Base {
  tag: string;
  constructor(tag: string) { this.tag = tag; }
  name(): string { return "base " + this.tag; }
}
class Derived extends Base { override name(): string { return "derived " + this.tag + " < " + super.name(); } }
class Plain extends Base {}
class Structural { n = 1; name(): string { return "structural " + this.n++; } }
class Unrelated { other = 2; }
console.log(call(new Base("a")), call(new Derived("b")), call(new Plain("c")), call<Base>(new Derived("d")));
console.log(call(new Structural()), twice(new Structural()), twice<Structural>(null));

// Object literals: a method, a function-valued field, a field written later.
let count = 0;
const literal = { name(): string { return "literal " + ++count; } };
const field = { name: (): string => "field" };
console.log(call(literal), twice(literal), call(field));
field.name = (): string => "field again";
console.log(call(field));

// An own property shadows the class's method, for that instance only (direct method assignment is rejected).
class Shade { name(): string { return "shade"; } }
class Masked extends Shade {
  mask(text: string): void { super.name = (): string => text; }
}
const shadowed = new Masked();
const beside = new Masked();
console.log(call(shadowed), call(beside));
shadowed.mask("mask");
console.log(call(shadowed), twice(shadowed), call<Shade>(shadowed), call(beside));

// A union as the type argument.
type Either = Base | Shade | Structural | { name(): string };
const mixed: Either[] = [new Derived("u"), new Structural(), literal, shadowed];
console.log(mixed.map((value) => call<Either>(value)).join("|"));

// A getter returns the function; it runs once a call, and before the call. A throwing getter throws from the read.
class Getter {
  reads = 0;
  get name(): () => string { this.reads++; const n = this.reads; return () => "getter " + n; }
}
const getter = new Getter();
console.log(call(getter), twice(getter), getter.reads);
class Broken { get name(): () => string { throw new RangeError("read"); } }
class Throws { name(): string { throw new SyntaxError("call"); } }
console.log(attempt(() => call(new Broken())), attempt(() => call(new Throws())));

// Optional methods, present and absent.
class Optional { name?(): string; }
class Filled extends Optional { override name(): string { return "filled"; } }
console.log(maybe(new Filled()), maybe(new Optional()), maybe<Maybe>({}), maybe(new Base("m")));

// A class value whose static method answers, own and inherited.
class Statics { static label = "S"; static name2(): string { return "static " + this.label; } }
class Inherits extends Statics { static override label = "I"; }
interface Named2 { name2(): string }
function call2<T extends Named2>(value: T): string { return value.name2(); }
console.log(call2(Statics), call2(Inherits));
class Bare { static name2(): string { return "bare"; } }
class BareChild extends Bare {}
console.log(call2(Bare), call2(BareChild));
function patch(target: { name2: () => string }): void { Object.assign(target, { name2: (): string => "static shadow" }); }
class BareLeaf extends BareChild {}
patch(BareChild);
console.log(call2(Bare), call2(BareChild), call2(BareLeaf));

// With arguments the member is read before they run, a getter included.
interface Greets { greet(who: string): string }
function greet<T extends Greets>(value: T, who: () => string): string { return value.greet(who()); }
class Greeter { greet(who: string): string { return "hello " + who; } }
class GreetGetter { get greet(): (who: string) => string { console.log("read"); return (who) => "got " + who; } }
const who = (): string => { console.log("argument"); return "w"; };
console.log(greet(new Greeter(), who));
console.log(greet(new GreetGetter(), who));
console.log(new Unrelated().other);
