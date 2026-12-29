// RE-2: built-in classes are recognised by their hidden members, not by a class-name string: a user class that happens to
// be called WeakRef / FinalizationRegistry is an ordinary class with ordinary properties.
class WeakRef { a = 1; b = "x"; }
class FinalizationRegistry { n = 2; }
const w = new WeakRef();
console.log(Object.keys(w), JSON.stringify(w), String(w));
console.log(w);
const f = new FinalizationRegistry();
console.log(Object.keys(f), JSON.stringify(f), String(f));
