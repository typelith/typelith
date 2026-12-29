// Literal and dynamically constructed keys must hash alike for every string representation.
const m = new Map<string, number>();
m.set("abc", 1);
m.set("", 2);
m.set("é中", 3);
m.set("😀", 4);
m.set("abcdefghijk", 5);
const keys = ["xabc".slice(1), "x".slice(1), "xé中".slice(1), "x😀".slice(1), "xabcdefghijk".slice(1)];
for (let i = 0; i < keys.length; i++) {
  const key = keys[i] as string;
  console.log(m.get(key), m.has(key));
}
console.log(m.get("abc"), m.get(""), m.get("é中"), m.get("😀"), m.get("abcdefghijk"));
m.set(keys[2] as string, 30);
console.log(m.get("é中"), m.size, m.delete(""), m.has(""));
