const from = {
  get [Symbol.dispose]() { console.log("dispose"); return 1; },
  get z() { console.log("z"); return 2; },
  get [Symbol.asyncDispose]() { console.log("asyncDispose"); return 3; },
  get a() { console.log("a"); return 4; }
};
class Target { first = 1; declare z: number; }
const to = new Target();
const source: { z: number } = from;
Object.assign(to, source);
const copy = { ...to, end: 5 };
console.log(Object.keys(to).join(","), Reflect.ownKeys(to).length);
console.log(Object.keys(copy).join(","), Reflect.ownKeys(copy).length);
const original = Reflect.ownKeys(from);
const assigned = Reflect.ownKeys(to);
const spread = Reflect.ownKeys(copy);
console.log(assigned[3] === original[2], assigned[4] === original[3]);
console.log(spread[4] === original[2], spread[5] === original[3]);
export {};
