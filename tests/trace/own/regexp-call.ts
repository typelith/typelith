// RegExp called without `new` returns a regular expression that it gets, unless there are other flags.
const re = /a/g;
re.lastIndex = 3;
console.log(RegExp(re) === re, RegExp(re).lastIndex, RegExp(re, undefined) === re, RegExp(re, "g") === re, RegExp(re, "i").flags);
console.log(new RegExp(re) === re, new RegExp(re).lastIndex, new RegExp(re, undefined).flags);
console.log(RegExp("b+").source, RegExp("b", "i").test("B"));
function make(p: string | RegExp) { return RegExp(p); }
console.log(make(re) === re, make("x").source);
const R = RegExp;
console.log(R(re) === re);
const args: [RegExp] = [re];
console.log(RegExp(...args) === re);
