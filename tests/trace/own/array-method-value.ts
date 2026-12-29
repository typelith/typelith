const a = [1, 2];
const b = [3, 4];
console.log(a.join === b.join, a.push === b.push);
const join = a.join as (this: unknown, ...args: unknown[]) => string;
console.log(join.call(b, ':'), join.apply(a, ['/']));
try { join.call(null); } catch (e) { console.log((e as Error).name); }
const push = a.push as (this: unknown, ...items: number[]) => number;
console.log(push.call(b, 5), b.join());
