// @deviation: #1 — The result of a structural call is checked against its declared type: `2` from a method declared `void | string` throws TypeError; JS does not check and prints 2.
// Only a result declared exactly `void` is dropped. A union with `void` in it is checked member by member, also where a
// std method stands in for the structural one.
interface Fits { push(v: number): void | number }
interface Wrong { push(v: number): void | string }
const xs: number[] = [];
const fits: Fits = xs;
console.log(fits.push(1));
const wrong = xs as unknown as Wrong;
try { console.log(wrong.push(2)); } catch (e) { console.log(e instanceof TypeError); }
console.log(xs);
