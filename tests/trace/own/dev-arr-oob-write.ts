// @deviation: #3 — Arrays are dense; writing past a.length throws RangeError instead of growing the array
const a = [1, 2, 3];
a[3] = 4;
console.log(a.length);
try {
  a[10] = 5;
  console.log("grew", a.length);
} catch (e) {
  console.log("caught", e instanceof RangeError);
}
console.log(a.length, a.join(","));
