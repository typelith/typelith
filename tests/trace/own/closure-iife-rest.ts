// Untyped rest parameters inferred as fixed tuples (IIFEs, contextually typed arrows).
console.log((function (a, b, c, d, e, ...args) { return args.length + a + e; })(1, 2, 3, 4, 5));
console.log((function (a, ...args) { return args.length + a + args[0]! + args[1]!; })(1, 2, 3));
console.log(((x, ...rest) => rest.join("-") + x)("a", "b", "c"));
function apply2(f: (...xs: [number, string]) => string): string { return f(1, "z"); }
console.log(apply2((...xs) => xs.join("/")));
