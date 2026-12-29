// map / filter / forEach / reduce.
const xs = [1, 2, 3, 4, 5, 6];
console.log(xs.map((x) => x * x).join(","));
console.log(xs.map((x, i) => x * i).join(","));
console.log(xs.filter((x) => x % 2 === 0).join(","));
console.log(xs.reduce((acc, x) => acc + x, 0), xs.reduce((acc, x) => acc * x, 1));
console.log(xs.reduce((acc, x) => acc + String(x), ""));
let s = "";
xs.forEach((x, i) => {
  s += `${i}:${x} `;
});
console.log(s);
const words = ["apple", "kiwi", "banana", "fig"];
console.log(words.map((w) => w.length).join(","), words.filter((w) => w.length > 3).join(","));
const lens = words.reduce((acc, w) => {
  acc.push(w.length);
  return acc;
}, [] as number[]);
console.log(lens.join("+"));
console.log(xs.map((x) => x / 2).filter((x) => x > 1).map((x) => x.toFixed(1)).join(" "));
