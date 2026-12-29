interface Five { a?: number; b?: number; c?: number; d?: number; e?: number }
interface Four { a?: number; b?: number; c?: number; d?: number }
function id<T>(x: T): T {
  return x;
}
const five = id<Five>({ b: 2 });
const four = id<Four>({ b: 2 });

// four optional members: exact
const s4 = { ...four };
console.log(Object.keys(s4).join(), "a" in s4, JSON.stringify(s4));
const a4 = Object.assign({}, four);
console.log(Object.keys(a4).join(), "a" in a4, JSON.stringify(a4));

// With five optional members only b is present.
const s5 = { ...five };
console.log(Object.keys(s5).join(), "a" in s5, JSON.stringify(s5));
const a5 = Object.assign({}, five);
console.log(Object.keys(a5).join(), "a" in a5, JSON.stringify(a5));

// the values read are the same as in JS
console.log(s5.a, s5.b, a5.b, a5.e);

// Object.assign onto an existing object is exact for any number of optional members
const target: Five = { e: 5 };
Object.assign(target, five);
console.log(Object.keys(target).join(), "a" in target, JSON.stringify(target));
