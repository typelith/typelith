// Labeled break and continue across nested loops.
outer: for (let i = 0; i < 5; i++) {
  for (let j = 0; j < 5; j++) {
    if (j === 3) continue outer;
    if (i === 3) break outer;
    console.log(i, j);
  }
}
let found = -1;
search: for (let a = 1; a < 20; a++) {
  for (let b = a; b < 20; b++) {
    for (let c = b; c < 30; c++) {
      if (a * a + b * b === c * c && a + b + c === 24) {
        found = a * 10000 + b * 100 + c;
        break search;
      }
    }
  }
}
console.log(found);
let n = 0;
block: {
  n = 1;
  if (n > 0) break block;
  n = 2;
}
console.log(n);
let w = 0;
loop1: while (w < 10) {
  w++;
  let v = 0;
  do {
    v++;
    if (v === 2) continue loop1;
  } while (v < 5);
  console.log("never");
}
console.log(w);
