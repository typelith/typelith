// Reflection on JSON.parse results without a static type.
const v = JSON.parse('{"name":"n","list":[1,2],"nested":{"k":true}}');
console.log(Object.keys(v as object));
console.log(Object.values(v as object));
const e = Object.entries(v as object);
console.log(e.length, e[0]);
const arr = JSON.parse("[10, 20]");
console.log(Object.keys(arr as object), Object.entries(arr as object));
const empty = JSON.parse("{}");
console.log(Object.keys(empty as object), empty);
