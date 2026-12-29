// sort with comparators (stable) and default string sort.
const nums = [5, 3, 10, 1, -2, 7.5, 3];
nums.sort((a, b) => a - b);
console.log(nums.join(","));
nums.sort((a, b) => b - a);
console.log(nums.join(","));
const def = [10, 9, 1, 100, 25, 2];
def.sort();
console.log(def.join(","));
const words = ["pear", "Apple", "banana", "apple", "cherry", ""];
words.sort();
console.log(words.join("|"));
words.sort((a, b) => a.length - b.length);
console.log(words.join("|"));
const pairs = [[3, 1], [1, 2], [3, 0], [1, 1], [2, 5]];
pairs.sort((a, b) => a[0]! - b[0]!);
console.log(pairs.map((p) => `${p[0]}:${p[1]}`).join(" "));
const big: number[] = [];
let seed = 7;
for (let i = 0; i < 500; i++) {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  big.push(seed % 1000);
}
big.sort((a, b) => a - b);
let ok = true;
for (let i = 1; i < big.length; i++) if (big[i - 1]! > big[i]!) ok = false;
console.log(ok, big[0], big[250], big[499]);
