// RE-2: the real WeakRef / FinalizationRegistry have only hidden (#) fields: no own properties, @@toStringTag by name.
const target = { a: 1 };
const ref = new WeakRef(target);
console.log(Object.keys(ref), JSON.stringify(ref), String(ref), ref.deref() === target);
console.log(ref);
const reg = new FinalizationRegistry<number>(() => {});
reg.register(target, 1);
console.log(Object.keys(reg), JSON.stringify(reg), String(reg), reg);
class MyRef extends WeakRef<object> {}
const mine = new MyRef(target);
console.log(Object.keys(mine), String(mine), mine.deref() === target);
