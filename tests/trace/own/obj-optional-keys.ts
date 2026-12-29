// Optional slots distinguish absence from an own property whose value is undefined.
type K = 'a' | 'b' | 'c';
const p: Partial<Record<K, number>> = { a: 1 };
console.log(p.a, p.b, p.c, Object.keys(p).join());
p.b = 2;
console.log(p.a, p.b, p.c, Object.keys(p).join());
console.log('a' in p, 'b' in p, 'c' in p);
const explicit: Partial<Record<K, number | undefined>> = p;
explicit.c = undefined;
console.log(Object.keys(p), Object.values(p), Object.entries(p));
console.log('c' in p, JSON.stringify(p), p);
explicit.a = undefined;
p.b = 3;
console.log(Object.keys(p), Object.values(p), Object.entries(p), JSON.stringify(p), p);

// Same layout and initial descriptor, independent per-object presence and order.
interface Props { a?: number | undefined; b?: number | undefined; c?: number | undefined }
function empty(): Props { return {}; }
const first = empty();
const second = empty();
first.c = undefined;
first.b = 20;
first.a = 10;
second.b = undefined;
console.log(Object.keys(first), Object.values(first), Object.entries(first), first);
console.log(Object.keys(second), 'a' in second, 'b' in second, 'c' in second, second);

// Array indices sort numerically; 2^32-1, leading zeros and negatives are strings.
interface Ordered {
  '10'?: number | undefined; '2'?: number | undefined; '0'?: number | undefined; '4294967294'?: number | undefined;
  '4294967295'?: number | undefined; '01'?: number | undefined; '-1'?: number | undefined; z?: number | undefined; a?: number | undefined;
}
const ordered: Ordered = { z: 1, '10': 10 };
ordered.a = undefined;
ordered['4294967295'] = 50;
ordered['4294967294'] = 40;
ordered['2'] = 2;
ordered['01'] = 3;
ordered['0'] = 0;
ordered['-1'] = -1;
ordered.z = 9;
console.log(Object.keys(ordered), Object.values(ordered), Object.entries(ordered));
console.log(JSON.stringify(ordered), ordered);

// Guarded/union receivers use the same reflection update as direct shape writes.
function assign(v: Props | { other: string; b?: number | undefined }): void { v.b = undefined; }
const union: { other: string; b?: number | undefined } = { other: 'x' };
assign(union);
assign(second);
console.log(Object.keys(union), Object.entries(union), 'b' in union, union);
console.log(Object.keys(second));
