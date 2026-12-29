// Mutated captured variables (boxed captures).
function makeCounter(): () => number {
  let count = 0;
  return () => {
    count++;
    return count;
  };
}
const c1 = makeCounter();
const c2 = makeCounter();
console.log(c1(), c1(), c1(), c2(), c1(), c2());
let total = 0;
const addTo = (n: number): void => {
  total += n;
};
addTo(5);
addTo(10);
console.log(total);
total = 100;
addTo(1);
console.log(total);
function account(): { dep: (n: number) => void; bal: () => number } {
  let balance = 0;
  return {
    dep: (n) => {
      balance += n;
    },
    bal: () => balance,
  };
}
const acc = account();
acc.dep(30);
acc.dep(12);
console.log(acc.bal());
let label = "a";
const read = (): string => label;
label = "b";
console.log(read());
