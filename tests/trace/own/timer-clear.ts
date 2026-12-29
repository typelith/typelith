// clearTimeout before firing, clearing twice, clearing unknown ids, clearing an equal-delay sibling.
const a = setTimeout(() => console.log("a must not run"), 5);
clearTimeout(a);
clearTimeout(a);
clearTimeout(12345);
clearTimeout(undefined);
let b = 0;
const first = setTimeout(() => {
  console.log("first runs and cancels second");
  clearTimeout(b);
}, 5);
b = setTimeout(() => console.log("second must not run"), 5);
const c = setTimeout(() => console.log("c runs"), 200);
console.log(c !== b, first !== c);
