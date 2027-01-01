// Object.assign with literals that are written out: every argument is evaluated before the first write, and setters run in order.
const log: string[] = [];
const say = <T>(what: string, value: T): T => { log.push(what); return value; };
class Box {
  plain = 0;
  #inner = 0;
  get held(): number { return this.#inner; }
  set held(value: number) { log.push("set held " + value + " plain " + this.plain); this.#inner = value; }
  f: () => string = () => "old";
}
const box = new Box();
const result = Object.assign(say("target", box), { plain: say("a", 1), held: say("b", 2) }, { plain: say("c", 3), f: () => "new" });
console.log(log.join(), result === box, box.plain, box.held, box.f());

log.length = 0;
try { Object.assign(box, { plain: say("d", 9) }, { held: ((): number => { throw new Error("no value"); })() }); } catch (e) { console.log((e as Error).message, box.plain, log.join()); }

const shape: { a: number; b?: string | undefined; c: number } = { a: 1, c: 1 };
Object.assign(shape, { b: "x" }, { a: 2 }, { b: undefined });
console.log(shape, Object.keys(shape).join(), "b" in shape);
const words: Record<string, number> = { one: 1 };
Object.assign(words, { two: 2, one: 11 }, { three: 3 });
console.log(words, Object.keys(words).join());

const self = { n: 1, m: 2 };
Object.assign(self, { n: self.m, m: self.n });
console.log(self);
const frozen = Object.freeze({ n: 1 }) as { n: number };
try { Object.assign(frozen, { n: 2 }); console.log("written"); } catch (e) { console.log((e as Error).name, frozen.n); }
const either = (box: Box | { plain: number }): number => Object.assign(box as { plain: number }, { plain: 5 }).plain;
console.log(either(new Box()), either({ plain: 1 }));
console.log(Object.keys(Object.assign(new Error("m"), { 2: "two", code: "E", 1: "one" })).join());
