// super() in a try statement, a repeated one and an early `new.target` below classes of the library: each attempt gets an object of the
// class that `new` named, with the fields of every class above it.
class Refused extends Error {
  code = 7;
  detail: string | undefined;
  readonly parts: number[] = [1.5];
  constructor(text: () => string) {
    const name = new.target.name;
    try { super(text()); } catch (e) { super("second: " + (e as Error).message); }
    this.name = name;
    this.parts.push(this.code);
  }
}
class Below extends Refused { deep = 0.25; count = 8; }
const bad = (): string => { throw new Error("no text"); };
for (const C of [Refused, Below]) for (const text of [() => "plain", bad]) {
  const e = new C(text);
  console.log(String(e), e instanceof Error, e instanceof C, e.constructor === C, e.code, e.detail, e.parts.join(), "deep" in e, typeof e.stack);
  console.log(Object.keys(e).join(), Object.hasOwn(e, "message"), Object.hasOwn(e, "cause"));
}

class Counted extends Map<string, number> {
  added = 0;
  last: string | undefined;
  constructor(first: () => [string, number][]) {
    const label = new.target.name;
    try { super(first()); } catch { super([[label, 1]]); }
    this.added += this.size;
    this.last = [...this.keys()].at(-1);
  }
  override set(key: string, value: number): this { return super.set(key, value * 2); }
}
const pairs = (): [string, number][] => [["a", 1], ["b", 2]];
for (const make of [() => new Counted(pairs), () => new Counted(() => { throw new Error("no pairs"); })]) {
  const m = make();
  m.set("z", 5);
  console.log(m instanceof Counted, m.added, m.last, m.size, [...m].join(";"), m.has("z"), m.delete("z"), m.size);
}

class Bytes extends Uint8Array {
  sum = 0;
  label: string;
  constructor(length: number) {
    const label = new.target.name;
    try { super(length); } catch (e) { console.log((e as Error).name); super(2); }
    this.label = label;
    this.fill(3);
    for (const b of this) this.sum += b;
  }
}
for (const n of [4, -1]) {
  const b = new Bytes(n);
  console.log(b instanceof Bytes, b.length, b.sum, b.label, b.join(), b.byteLength, b.buffer.byteLength);
}

class Bell extends EventTarget {
  rings = 0;
  readonly seen: string[] = [];
  constructor(on: string) {
    try { if (on === "") throw new Error("no name"); super(); } catch { super(); on = new.target.name; }
    this.addEventListener("ring", (e) => { this.rings++; this.seen.push(e.type + (e.target === this)); });
    this.seen.push(on);
  }
}
for (const name of ["door", ""]) {
  const bell = new Bell(name);
  bell.dispatchEvent(new Event("ring"));
  bell.dispatchEvent(new Event("ring"));
  console.log(bell instanceof EventTarget, bell.rings, bell.seen.join());
}
export {};
