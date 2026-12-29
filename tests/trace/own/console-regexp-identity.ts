// console.log recognises std's RegExp by class identity: a user class named RegExp prints and enumerates as
// an ordinary object; real regular expressions print as /source/flags and have no enumerable own properties.
class RegExp {
  a = 1;
  b = "x";
  c = "y";
}
const mine = new RegExp();
console.log(mine);
console.log(Object.keys(mine), JSON.stringify(mine));
const re = /a+(b)/gi;
console.log(re, [/x\/y/m, /(?:)/], { re: /z/y });
console.log(Object.keys(re), JSON.stringify({ re }));
