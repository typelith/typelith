// @max-vm-mb 512
// A local that is reassigned with a fresh heap value on every round of a loop must not
// keep the values it overwrote. Each pattern below allocates well over 512 MB of intermediates in total; the corpus runs this
// program under a 512 MB address-space cap (`@max-vm-mb`, Linux), so a collector that does not reclaim them fails it.

// `out += …` on a local string: 4096 rounds keep 4096 * 4097 / 2 code units of intermediates per call.
function repeatChars(n: number): string {
  let out = "";
  for (let i = 0; i < n; i++) out += String.fromCharCode(97 + (i % 26));
  return out;
}

// The same through a template and a literal.
function stamp(n: number): string {
  let out = "";
  for (let i = 0; i < n; i++) out = `${out}${i % 10}`;
  return out;
}

// A local array replaced by a grown copy every round.
function grow(n: number): number[] {
  let xs: number[] = [];
  for (let i = 0; i < n; i++) {
    const next = xs.slice();
    next.push(i);
    xs = next;
  }
  return xs;
}

let chars = 0;
let last = "";
for (let r = 0; r < 300; r++) {
  last = repeatChars(4096);
  chars += last.length;
}
console.log(chars, last.slice(0, 30), last.slice(-5));

let digits = 0;
for (let r = 0; r < 300; r++) digits += stamp(4096).length;
console.log(digits, stamp(25));

let sum = 0;
for (let r = 0; r < 200; r++) {
  const xs = grow(1000);
  sum += xs.length + xs[xs.length - 1]!;
}
console.log(sum);
