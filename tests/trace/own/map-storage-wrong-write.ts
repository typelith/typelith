const m = new Map<number, number>();
m.set(1, 2);
const lie = m as Map<unknown, unknown>;
console.log(lie.get(1), lie.get("1"));
lie.set(1, "wrong value");
console.log(lie.get(1));
