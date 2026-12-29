// Builtin primitives bound by t5-libbind (HK_INTRINSIC): Math.*, Array.push, length, charCodeAt
// (the frontend does not bind Math.min / max and String.fromCharCode to the lib.es2015.core.d.ts declarations yet)
const xs: number[] = [];
const n = xs.push(3);
xs.push(1);
xs.push(4);
console.log(n, xs.length, xs[0], xs[2]);
const names: string[] = ["a"];
names.push("b");
console.log(names.length, names[1]);
console.log(Math.abs(-2.5), Math.floor(-2.5), Math.ceil(2.1), Math.trunc(-7.9), Math.sqrt(16));
console.log(Math.imul(0x7fffffff, 3), Math.clz32(1), Math.fround(5.5), Math.fround(0.1) === 0.1);
const s = "héllo";
console.log(s.length, s.charCodeAt(1), s.charCodeAt(0), s.charCodeAt(99), s.charCodeAt(-1), s.charCodeAt(1.7));
const flags: boolean[] = [true];
flags.push(false);
console.log(flags.length, flags[1], flags[0]);
