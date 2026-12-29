let hits = 0;
class Plain {
  static x = 91;
  static get hidden(): number { hits++; return 92; }
  x = 3;
  get double(): number { hits++; return this.x * 2; }
}
class Tagged {
  static tag = "class";
  static toJSON(key: string): string { return this.tag + ":" + key; }
  child = new Plain();
  toJSON(key: string) { return { key, child: this.child }; }
}
const p = new Plain();
console.log(JSON.stringify(p), JSON.stringify(Plain), hits);
console.log(JSON.stringify({ p, ctor: Plain, items: [p, Plain, new Tagged()] }), hits);
console.log(JSON.stringify({ ctor: Tagged, instance: new Tagged() }));
console.log(JSON.stringify([Tagged, Plain]), hits);
console.log(JSON.stringify(p, ["double", "x", "hidden"]), hits);
console.log(JSON.stringify({ p, ctor: Plain }, (k, v) => v), hits);
