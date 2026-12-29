const s = new Set<number>(); s.add(1);
const lie = s as Set<unknown>;
console.log(lie.has("1"), lie.has(1));
lie.add("wrong key");
console.log(lie.size);
