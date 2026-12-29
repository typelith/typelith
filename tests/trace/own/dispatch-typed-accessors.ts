// Dispatch table accessor signatures are specialized by field type: number / boolean members are read and written through typed selectors (get:x:f64 and the like),
// and the thunk of each dispatched type adapts to its representation: f64 field, eqref field (shape), accessor, missing member, value converted through as.
// More than 4 implementations, so the access site uses the dispatch table (not devirtualized by CHAIN).

interface Body {
  x: number;
  live: boolean;
}
class B1 {
  x = 1.5;
  live = true;
}
class B2 {
  live = false;
  constructor(public x: number) {}
}
class B3 {
  private v = 2.25;
  get x(): number {
    return this.v * 2;
  }
  set x(n: number) {
    this.v = n / 2;
  }
  get live(): boolean {
    return this.v > 1;
  }
  set live(b: boolean) {
    if (!b) this.v = 0;
  }
}
class B4 {
  x = -0;
  live = true;
  extra = "e";
}
class B5 {
  live = true;
  x = 1e300;
}
const bodies: Body[] = [new B1(), new B2(7), new B3(), new B4(), new B5(), { x: 0.1, live: false }, { live: true, x: 3 }];
function step(bs: Body[]): number {
  let s = 0;
  for (const b of bs) {
    if (b.live) s += b.x;
    b.x = b.x * 2 + 0.5;
    b.live = !b.live;
  }
  return s;
}
for (let i = 0; i < 3; i++) console.log(step(bodies));
for (const b of bodies) console.log(b.x, b.live, Object.is(b.x, -0));

// a value missing a member converted through as: the typed read throws TypeError at the check, see typed-missing-member.ts

// a string read through a structural view for length (the non-object branch of dispatch)
interface Len {
  length: number;
}
const ls: Len[] = ["abc", [1, 2], { length: 5 }];
let tl = 0;
for (const l of ls) tl += l.length;
console.log(tl);
