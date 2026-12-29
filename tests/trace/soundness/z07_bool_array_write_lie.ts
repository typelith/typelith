// the i32 storage of boolean[] is checked on write: writing a string / number through `as unknown[]` throws TypeError (V8JS writes it)
const a: boolean[] = [true, false];
console.log(a.length, a[0]);
const u = a as unknown[];
u.push("s");
console.log(a.length);
u[0] = 1;
console.log(a[0]);
