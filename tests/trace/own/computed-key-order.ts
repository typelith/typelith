function keys(k: string): void {
  console.log(Object.keys({ [k]: 1, a: 2 }).join(","));
}
keys("b");
keys("a");
const base = { b: 1 };
console.log(Object.keys({ ...base, get a() { return 2; } }).join(","));
