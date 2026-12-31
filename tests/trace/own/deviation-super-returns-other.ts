// @deviation: #79 — A constructor that returns an object of an unrelated class throws a TypeError (V8 gives it to `new`, and to a class below as `this`).
class Other { tag = "other"; }
const other = new Other();
let given: unknown;
class Gives {
  made = "made";
  constructor(give: boolean) { if (give) return given as Gives; }
}
class Takes extends Gives {
  own = 1;
  constructor(give: boolean) { super(give); console.log("goes on", this === given, this.made); }
}
class Below extends Takes { below = 2; }

console.log(new Takes(false) instanceof Takes);
given = other;
for (const [name, make] of [["Gives", () => new Gives(true)], ["Takes", () => new Takes(true)], ["Below", () => new Below(true)]] as const) {
  try { make(); console.log(name, "made"); } catch (e) { console.log(name, e instanceof TypeError); }
}
console.log(Object.keys(other).join());
// An object of the class itself or of one below it is taken
given = new Below(false);
console.log(new Takes(true) === given, new Below(true) === given);
export {};
