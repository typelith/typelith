// Two labels on one loop name the same loop.
let n = 0;
outer: inner: while (++n < 3) {
  if (n === 1) continue outer;
  continue inner;
}
console.log(n);
a: b: for (let i = 0; i < 4; i++) {
  c: d: for (const x of [1, 2, 3]) {
    try {
      if (x === 2) continue c;
      if (i === 1) continue a;
      if (i === 2) continue b;
      if (i === 3) break a;
      console.log(i, x);
      if (x === 3) break d;
    } finally { console.log("finally", i, x); }
  }
}
e: f: { if (n > 0) break e; console.log("skipped"); }
g: h: do { n++; if (n < 6) continue g; break h; } while (true);
console.log(n);
export {};
