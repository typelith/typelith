// some / every / find / findIndex.
const xs = [3, 8, 12, 5, 20];
console.log(xs.some((x) => x > 15), xs.some((x) => x > 25), xs.every((x) => x > 2), xs.every((x) => x > 3));
console.log(xs.find((x) => x > 10), xs.find((x) => x > 100), xs.findIndex((x) => x > 10), xs.findIndex((x) => x < 0));
const empty: number[] = [];
console.log(empty.some((x) => x > 0), empty.every((x) => x > 0), empty.find((x) => x > 0));
let visited = 0;
xs.some((x) => {
  visited++;
  return x === 12;
});
console.log(visited);
const names = ["ann", "bob", "cat"];
console.log(names.find((n) => n.startsWith("b")), names.findIndex((n) => n === "cat"));
