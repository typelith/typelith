// Map with string keys: get/set/has/size and overwrite.
const m = new Map<string, number>();
m.set("one", 1);
m.set("two", 2).set("three", 3);
console.log(m.size, m.get("one"), m.get("two"), m.get("four"), m.has("three"), m.has("x"));
m.set("one", 100);
console.log(m.size, m.get("one"));
const k = "tw" + "o";
console.log(m.get(k), m.has(k));
const empty = new Map<string, string>();
console.log(empty.size, empty.get(""), empty.has(""));
empty.set("", "blank");
console.log(empty.get(""), empty.size);
