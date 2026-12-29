// RE-1: __strictEquals / __sameValueZero compare objects by identity (not a 31-bit hash); splice counts
// arguments, not values (splice(0, undefined) deletes nothing).
class P { n: number; constructor(n: number) { this.n = n; } }
const a = new P(1);
const b = new P(1);
const objs: unknown[] = [a, b, "x", 1, NaN, null, undefined, 10n];
console.log(objs.indexOf(a), objs.indexOf(b), objs.indexOf(new P(1)));
console.log(objs.includes(a), objs.includes(new P(1)), objs.includes(NaN), objs.indexOf(NaN));
console.log(objs.lastIndexOf(b), objs.includes(10n), objs.includes(null), objs.includes(undefined));
const many: P[] = [];
for (let i = 0; i < 2000; i++) many.push(new P(i));
let hits = 0;
for (let i = 0; i < 2000; i++) if (many.includes(new P(i) as P)) hits++;
console.log("false hits", hits, many.indexOf(many[1999]!), many.lastIndexOf(many[0]!));
console.log(Object.is(a, a), Object.is(a, b), Object.is(NaN, NaN), Object.is(0, -0));
const fn1 = () => 1;
const fn2 = () => 1;
const mixed: unknown[] = [fn1, [1], fn2, [1]];
console.log(mixed.indexOf(fn2), mixed.includes(fn1), mixed.includes([1]), mixed.indexOf(mixed[3]));
const s1 = [1, 2, 3];
const r1 = s1.splice(0, undefined);
console.log(r1, s1);
const s2 = [1, 2, 3];
console.log(s2.splice(1), s2);
const s3 = [1, 2, 3];
console.log(s3.splice(1, undefined, 9, 8), s3);
const s4 = [1, 2, 3];
console.log(s4.splice(0, 2), s4);
