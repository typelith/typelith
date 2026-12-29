class Receiver {
  first = 0;
  declare z: number;
  set x(v: number) { console.log("set x", v); }
  set y(v: number) { console.log("set y", v); }
}
const from = {
  get x() { console.log("get x"); return 1; },
  z: 2, "10": 10,
  get y() { console.log("get y"); return 3; },
  "2": 2
};
const receiver = new Receiver();
const xy: { x: number; y: number } = from;
const more = { q: 9, z: 4, "1": 1 };
const update: { z: number } = more;
Object.assign(receiver, xy, update);
console.log(Object.keys(receiver).join(","), JSON.stringify(receiver));
export {};
