const a = { z: 1, "10": 10, "01": 11, "4294967295": 4 };
const b = { "2": 2, z: 3, end: 8, "4294967294": 5 };
const plain = { first: 0, ...a, mid: 7, ...b, last: 9 };
const literal = {
  first: 0, ...a,
  get mid(): number { return this.z; },
  ...b, last: 9,
  total() { return this.mid + this.last; }
};
console.log(Object.keys(plain).join(","), plain.z);
console.log(Object.keys(literal).join(","), literal.total());
console.log(JSON.stringify(literal));
const overwritten = { ...a, get result(): number { return this.z; }, z: 7, tail: 1 };
console.log(Object.keys(overwritten).join(","), overwritten.result);
export {};
