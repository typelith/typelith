// receivers family: copying object literal methods (which may use `this`) by spread through a type alias / intersection type is rejected by the frontend with TSS1057 (see expect-reject.txt).
type N = { name: string } & { id: number } & { get(): number };
const o: N = { name: "n", id: 1, get(): number { return this.id * 2; } };
const p = { ...o };
console.log(Object.keys(p).join(","), typeof p.get);
console.log(p.get());
