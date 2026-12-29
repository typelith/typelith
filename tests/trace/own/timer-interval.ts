// setInterval repeats until cleared from inside its own callback; a cleared interval never runs.
// Each interval's ticks are collected separately, so nothing depends on how they interleave.
const a: number[] = [];
const b: number[] = [];
let finished = 0;
function done(): void {
  finished++;
  if (finished === 2) setTimeout(() => console.log("a", a.join(","), "b", b.join(",")), 0);
}
const ia = setInterval(() => {
  a.push(a.length + 1);
  if (a.length === 4) {
    clearInterval(ia);
    done();
  }
}, 5);
const ib = setInterval(() => {
  b.push(b.length + 1);
  if (b.length === 2) {
    clearInterval(ib);
    clearInterval(ib);
    done();
  }
}, 3);
const never = setInterval(() => console.log("never"), 5);
clearInterval(never);
console.log("scheduled");
