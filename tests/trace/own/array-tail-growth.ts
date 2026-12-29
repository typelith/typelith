// Array storage growth leaves the slots past the length uninitialized: reads past the length,
// `length` growth after a shrink, push into a slot that held an element before a shrink, and the std operations that
// move elements inside the storage (unshift, splice, copyWithin, shift) on every element representation.
class Cell {
  v: number;
  next: Cell | null = null;
  constructor(v: number) {
    this.v = v;
  }
}

// number[] (doubles): grown by push past several capacities, then shrunk and pushed again
const d: number[] = [];
for (let i = 0; i < 100; i++) d.push(i * 1.5);
console.log("double", d.length, d[99], d[100], d[127], d[1000]);
d.length = 10;
console.log("double shrink", d.length, d[9], d[10], d[99]);
d.push(-2.5);
console.log("double push", d.length, d[10], d[11], d.join(","));

// integers
const n: number[] = [];
for (let i = 0; i < 70; i++) n.push(i);
n.length = 3;
n.push(7, 8);
console.log("int", n.length, n.join(","), n[5], n[69], n.indexOf(69), n.includes(68));

// optional numbers
const q: (number | undefined)[] = [];
for (let i = 0; i < 20; i++) q.push(i % 3 === 0 ? undefined : i);
q.length = 4;
console.log("optional", q.length, q.join(","), q[4], q[19]);
q.length = 9;
let qs = "";
for (let i = 0; i < 10; i++) qs += q[i] === undefined ? "u" : String(q[i]);
console.log("optional grow", q.length, qs);

// references: a popped element is not seen again through the storage tail
const o: (Cell | undefined)[] = [];
for (let i = 0; i < 37; i++) o.push(new Cell(i));
o.length = 5;
console.log("ref shrink", o.length, o[5], o[36]);
o.length = 40;
let os = "";
for (let i = 0; i < 41; i++) os += o[i] === undefined ? "." : String(o[i]!.v);
console.log("ref grow", o.length, os);
o.push(new Cell(99));
console.log("ref push", o.length, o[40]!.v, o[41], o.includes(undefined));

// strings: elements moved within the storage after growth
const s: string[] = [];
for (let i = 0; i < 9; i++) s.push("s" + i);
s.unshift("u0", "u1");
s.splice(3, 0, "p", "q", "r");
console.log("str", s.length, s.join(), s[s.length]);
s.copyWithin(0, 10);
console.log("copyWithin", s.join());
s.splice(2, 6);
console.log("splice", s.length, s.join(), s[s.length], s[13]);
for (let i = 0; i < 20; i++) s.push("t" + i);
s.shift();
s.pop();
console.log("push/shift/pop", s.length, s.slice(0, 4).join(), s.at(-1), s[s.length]);
const t = [...s, ...s];
console.log("spread", t.length, t[0], t[t.length - 1], t[t.length]);

// many arrays of references grown and shrunk while their elements form cycles (collections in between)
const keep: Cell[][] = [];
let total = 0;
for (let round = 0; round < 200; round++) {
  const a: Cell[] = [];
  for (let i = 0; i < 50 + (round % 13); i++) {
    const c = new Cell(round + i);
    if (a.length > 0) {
      c.next = a[a.length - 1]!;
      a[a.length - 1]!.next = c;
    }
    a.push(c);
  }
  a.length = round % 7;
  for (let i = 0; i < 3; i++) a.push(new Cell(-i));
  for (const c of a) total += c.v;
  if (round % 10 === 0) keep.push(a);
}
let kept = 0;
for (const a of keep) for (const c of a) kept += c.v + (c.next === null ? 0 : 1);
console.log("cycles", total, keep.length, kept);
