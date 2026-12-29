const xs: number[] = [];
for (let i = 0; i < 5; i++) xs.push(i * i);
let label = 'none';
try {
  if (xs.length > 3) throw new Error('long');
  label = 'short';
} catch (e) {
  label = (e as Error).message;
} finally {
  label += '!';
}
function sum(a: number[]): number { let s = 0; for (const x of a) s += x; return s; }
const total = sum(xs);
console.log(label, total, xs.join(','));
export {};
