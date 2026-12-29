// release regression: a class field written through a structural alias (a covariant closure return
// widens `() => Box` to `() => { n: number }`) holds 1.5; reading it back through `instanceof Box` must stay a double.
// Integer field ranges must cover every write, including by-name writes on structural types.
class Box {
  n: number = 1;
}
function makeBox(): Box {
  return new Box();
}
function twice(b: Box): number {
  return (b.n * 2) | 0;
}
function viaAlias(): number {
  const produce: () => { n: number } = makeBox;
  const alias: { n: number } = produce();
  alias.n = 1.5;
  if (alias instanceof Box) return twice(alias);
  return 0;
}
console.log("covariant", viaAlias());

class Counter {
  #count = 0;
  bump(by: number): number {
    this.#count = (this.#count + by) >>> 0;
    return this.#count;
  }
  half(): number {
    this.#count = this.#count / 2;
    return this.#count;
  }
}
const c = new Counter();
c.bump(3);
console.log("hidden", c.half(), c.bump(1));

// A hidden field written only with uint32 values: the M2 range lets the loop run on integers; the output is the same.
class Mixer {
  #h = 0x6a09e667;
  mix(rounds: number): number {
    let a = this.#h;
    for (let i = 0; i < rounds; i++) a = (a + ((a >>> 2) | (a << 30))) >>> 0;
    this.#h = (this.#h + a) >>> 0;
    return this.#h;
  }
}
const m = new Mixer();
console.log("mixer", m.mix(64), m.mix(3));
