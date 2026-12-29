// (BUGS5-4): `o[k]` with o: T and k: K extends keyof T is rejected statically (TSS8001, members are only known per instantiation); it must never reach M4 as an ICE.
function pluck<T, K extends keyof T>(o: T, k: K): T[K] { return o[k]; }
console.log(pluck({ a: 1, b: "x" }, "b"));
