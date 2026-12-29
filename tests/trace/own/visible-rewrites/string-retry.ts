// The inner loop recomputes a candidate from the same prefix and only the last one is kept: no attempt may stay in the result.
function choose(n: number, tries: number) {
  let s = "";
  for (let i = 0; i < n; i++) {
    let next = "", j = 0;
    do { next = s; next += j; j++; } while (j < tries);
    s = next;
  }
  return s;
}
function twoSteps(n: number, tries: number) {
  let s = "";
  for (let i = 0; i < n; i++) {
    let next = "", j = 0;
    do { next = s; next += j; next += ","; j++; } while (j < tries);
    s = next;
  }
  return s;
}
function afterRetry(n: number, tries: number) {
  let s = "";
  for (let i = 0; i < n; i++) {
    let j = 0;
    do { j++; } while (j < tries);
    s += j;
  }
  return s;
}
let clock = 0;
const ok = () => ++clock % 3 === 0;
function until(n: number) {
  let s = "";
  for (let i = 0; i < n; i++) { let c = ""; while (true) { c = s; c += clock; if (ok()) break; } s = c; }
  return s;
}
console.log(choose(2, 1), choose(2, 2), choose(3, 1), choose(3, 4));
console.log(twoSteps(2, 1), twoSteps(3, 3), afterRetry(3, 2), until(3));
