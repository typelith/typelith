// A constant number as key names a member by its string, whether or not it is an array index.
enum E { N = -1, Zero = 0, Half = 2 }
const o = { 1.5: "x", 0: "zero", 1e21: "big" };
const p: { [E.N]: string; [E.Half]: number } = { [E.N]: "n", [E.Half]: 2 };
console.log(o[1.5], o[0], o[1e21], p[E.N], p[E.Half], p[-1]);
p[E.N] = "changed";
o[1.5] += "y";
console.log(p[E.N], o[1.5], Object.keys(o).join(), Object.keys(p).join());

class Table { 0.5 = "half"; 7 = "seven"; [-2]() { return "minus two"; } }
const t = new Table();
t[0.5] += "!";
console.log(t[0.5], t[7], t[-2]());

function read(x: { readonly 0.25?: number; readonly [-3]?: number }): string { return `${x[0.25] ?? "none"} ${x[-3] ?? "none"}`; }
console.log(read({ 0.25: 1 }), read({ [-3]: 3 }), read({}));


const negative = [1, 2, 3];
console.log(negative[-1], negative[1.5]);
