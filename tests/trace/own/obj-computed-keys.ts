// Computed property keys with literal types.
const K = "dyn";
const N = 5;
const o2 = { [K]: 1, [N]: "five", plain: true };
console.log(o2, o2.dyn, o2[5]);
const o3 = { [K]: 1 }; o3[K] = 4; o3[K] += 1; console.log(o3);
