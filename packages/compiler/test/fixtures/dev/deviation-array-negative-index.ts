// Registered subset deviation: an array write at a negative or non-integer index throws RangeError (JS adds a
// non-index property to the array and keeps the length). Node prints wrote 3 twice; the expected output is in the .dev.expected of the same name.
const a = [1, 2, 3];
const keys = [-1, 0.5];
for (const k of keys) {
  try {
    a[k] = 9;
    console.log("wrote", a.length);
  } catch (e) {
    console.log("caught", e instanceof RangeError);
  }
}
console.log(a.join(","));
