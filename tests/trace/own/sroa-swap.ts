// A read that SROA forwards to an older version of a variable, after that variable has been written again.
function arr(n: number): number { let x = 0, y = 0; [x, y] = [n + 1, x + 2]; [x, y] = [y, x]; return x * 10 + y; }
function obj(n: number): number { let x = 0, y = 0; ({ a: x, b: y } = { a: n + 1, b: x + 2 }); ({ a: x, b: y } = { a: y, b: x }); return x * 10 + y; }
function lit(n: number): number { let x = 0, y = 0; x = n + 1; y = x + 2; const o = { a: y, b: x }; x = o.a; y = o.b; return x * 10 + y; }
function three(n: number): number { let a = n, b = n + 1, c = n + 2; a = a + 1; b = b + 1; c = c + 1; [a, b, c] = [c, a, b]; return a * 100 + b * 10 + c; }
function strs(n: number): string { let s = "a" + n, t = "b" + n; s = s + "!"; t = t + "?"; [s, t] = [t, s]; return s + t; }
function loop(n: number): number { let a = 1, b = 1; for (let i = 0; i < n; i++) { [a, b] = [b, a + b]; } return a; }
function branch(n: number): number { let x = n, y = 1; x = x + 1; if (n > 1) { [x, y] = [y, x]; y = y + x; } return x * 10 + y; }
for (const n of [0, 1, 5]) console.log(arr(n), obj(n), lit(n), three(n), strs(n), loop(n), branch(n));
