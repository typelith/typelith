// @deviation: #52 — An Error's `message` stays non-enumerable when first created by an assignment (V8 makes that property enumerable; only the constructor creates it non-enumerable).
const e = new Error();
e.message = "x";
console.log(Object.hasOwn(e, "message"), Object.keys(e).length, e.message);
