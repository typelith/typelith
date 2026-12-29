// console.log of plain objects (Node util.inspect format).
console.log({ a: 1, b: "x" });
console.log({});
console.log({ s: "it's", t: 'say "q"', u: `both ' and "` });
console.log({ n: -0, m: NaN, i: Infinity, nil: null, und: undefined, t: true });
console.log({ "with space": 1, "kebab-case": 2, _ok: 3, $no: 4, "1a": 5, "": 6, é: 7 });
console.log("label:", { x: 1 }, "and", { y: 2 });
console.log([{ a: 1 }, { a: 2 }]);
console.log({ arr: [1, 2, 3], empty: [], obj: {} });
console.log("%O / %j", { b: { c: 1 } }, { d: "e" });
console.log("%s", { s: 1 });
