// `void` promises that nobody needs the result, not that there is none: a function may return what a callback returned.
type Cb = () => void;
const say = (...a: unknown[]) => console.log(...a);
function relay(cb: Cb): void { return cb(); }
function twice(cb: Cb): void { return relay(cb); }
function dropped(cb: Cb): void { cb(); }
function bare(cb: Cb, early: boolean): void { if (early) return; return cb(); }
function withFinally(cb: Cb): void { try { return cb(); } finally { dropped(cb); } }
function bareFinally(cb: Cb): void { try { cb(); return; } finally { dropped(cb); } }
function nested(cb: Cb): void { try { try { return cb(); } finally { dropped(cb); } } finally { dropped(cb); } }
function caught(cb: Cb): void { try { return cb(); } catch { return; } }
function overridden(cb: Cb): void {
  for (let i = 0; i < 2; i++) {
    try { if (i === 0) return cb(); return; } finally { if (i === 0) continue; }
  }
}
const arrow = (cb: Cb): void => cb();
const silent = (): void => dropped(() => 1);
function even(n: number, cb: Cb): void { return n === 0 ? cb() : odd(n - 1, cb); }
function odd(n: number, cb: Cb): void { return n === 0 ? undefined : even(n - 1, cb); }
function loop(n: number): void { return n === 0 ? undefined : loop(n - 1); }
class Base {
  run(cb: Cb): void { return cb(); }
  get value(): void { return relay(() => "getter"); }
  static make(cb: Cb): void { return cb(); }
}
class Derived extends Base { override run(cb: Cb): void { return super.run(cb); } }
class Counting extends Base { override run(cb: Cb): number { cb(); return 7; } }
function box(cb: Cb): Cb { return () => cb(); }
const direct: unknown = relay(() => 42);
const viaVar: (cb: Cb) => void = relay;
say(direct, viaVar(() => 43), twice(() => 44), dropped(() => 45));
say(bare(() => 46, false), bare(() => 47, true), withFinally(() => 48), bareFinally(() => 49), nested(() => "deep"));
say(caught(() => 50), caught(() => { throw new Error("x"); }), overridden(() => 51));
say(arrow(() => ({ a: 1 })), silent(), even(4, () => "even"), even(3, () => "never"), loop(3));
const items: Base[] = [new Base(), new Derived(), new Counting()];
say(items.map(b => b.run(() => [1, 2])), items[0]!.value, Base.make(() => 1.5), box(() => true)());
say([1, 2].map(n => relay(() => n * 2)), [3].forEach(n => relay(() => n)));
async function later(cb: Cb): Promise<void> { try { return cb(); } finally { dropped(cb); } }
const settle = async () => { const v: unknown = await later(() => 52); say(v); };
void settle();
