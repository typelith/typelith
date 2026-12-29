// A value missing a member, converted through `as unknown as`. With more than 4 implementations the access site uses the dispatch table and the
// typed selector (get:x:f64) reads the missing member: undefined is not turned into NaN; the narrowing check throws TypeError
// (V8JS gets undefined, and `undefined + 1` is NaN).
interface Body {
  x: number;
  live: boolean;
}
class B1 { x = 1.5; live = true; }
class B2 { live = false; constructor(public x: number) {} }
class B3 { x = 3; live = true; }
class B4 { x = 4; live = false; }
class B5 { x = 5; live = true; }
function sum(bs: Body[]): number {
  let s = 0;
  for (const b of bs) s += b.x;
  return s;
}
console.log(sum([new B1(), new B2(2), new B3(), new B4(), new B5()]));
class Odd {
  live = true;
}
const odd = new Odd() as unknown as Body;
console.log(odd.live);
console.log(odd.x + 1, odd.x * 0 === 0);
