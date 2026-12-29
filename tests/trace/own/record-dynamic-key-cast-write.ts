function lie(): 0 | 1 { return 2 as 0 | 1; }
const r: Record<0 | 1, number> = { 0: 1, 1: 2 };
console.log("before write");
r[lie()] = 3;
console.log("after write");
