// A key that the compiler cannot know, written to `new C()`, where super() in a try statement gave another object than `new` made. It is an
// object of C all the same, and a read through a type of another class finds what was written.
class Base {
  tag: string;
  constructor(tag: string) { if (tag === "") throw new Error("empty"); this.tag = tag; }
  show(): string { return "Base " + this.tag; }
}
class Retry extends Base {
  constructor(tag: string) { try { super(tag); } catch { super("again"); } }
  override show(): string { return "Retry " + this.tag; }
}
class Below extends Retry { ring(): string { return "below"; } }
class Bell { ring(): string { return "bell"; } }
interface Rings { ring(): string }
function fill<T extends object>(o: T, key: string, value: unknown): T { (o as Record<string, unknown>)[key] = value; return o; }
const of = (...parts: string[]): string => parts.join("");
const viaView = (r: Rings): string => r.ring(), either = (r: Bell | Rings): string => r.ring();
for (const tag of ["first", ""]) {
  const r = fill(new Retry(tag), of("ri", "ng"), () => "own " + tag), b = fill(new Below(tag), of("no", "te"), 5);
  const rings = r as unknown as Rings;
  console.log(rings.ring(), viaView(rings), either(rings), r.show(), Object.keys(r).join(), r instanceof Retry, r instanceof Below);
  console.log(b.ring(), viaView(b), either(b), b.show(), Object.keys(b).join(), (b as unknown as { note: number }).note);
}
console.log(viaView(new Bell()), either(new Bell()));

// A parent that returns another object, here of a class below, which has a method of the name
class Gives {
  static given: Gives | undefined;
  constructor(give: boolean) { if (give && Gives.given !== undefined) return Gives.given; }
}
class Takes extends Gives {
  constructor(give: boolean) { try { super(give); } catch { super(false); } }
}
class Special extends Takes { ring(): string { return "special"; } }
const special = new Special(false);
Gives.given = special;
const mine = fill(new Takes(false), of("ri", "ng"), () => "mine"), theirs = fill(new Takes(true), of("no", "te"), 6);
console.log(viaView(mine as unknown as Rings), mine instanceof Takes, mine instanceof Special);
console.log(theirs === special, viaView(special), viaView(theirs as unknown as Rings), Object.keys(special).join());
export {};
