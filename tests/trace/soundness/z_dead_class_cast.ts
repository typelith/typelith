// dead class elimination: narrowing to a class with no instances must still check. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
class Ghost {
  v = 1;
}
class Other {
  w = 2;
}
const o: unknown = new Other();
console.log("before");
const g = o as Ghost;
console.log(g === null);
