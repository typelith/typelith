// A property read folds to an enum member constant only when the receiver itself is the enum object.
// An ordinary object whose property name matches a member of the enum its value is typed with must read the stored value.
enum E { A, B, C }
enum S { X = "x", Y = "y" }
const enum K { P = 10, Q = 20 }

const box: { A: E } = { A: E.B };
console.log("box.A", box.A, box.A === E.B);
const sbox: { X: S; Y: S } = { X: S.Y, Y: S.X };
console.log("sbox", sbox.X, sbox.Y);
const kbox: { P: K } = { P: K.Q };
console.log("kbox.P", kbox.P);

class Holder { A: E = E.C; B: E; constructor(b: E) { this.B = b; } }
const h = new Holder(E.A);
console.log("holder", h.A, h.B);
h.A = E.B;
console.log("holder after", h.A);

interface Slots { readonly C: E }
function pick(s: Slots): E { return s.C; }
console.log("iface", pick({ C: E.A }), pick({ C: E.B }));

const arr: { B: E }[] = [{ B: E.C }, { B: E.A }];
console.log("array", arr.map((o) => o.B).join(","));

function make(): { A: E } { console.log("make called"); return { A: E.C }; }
console.log("call receiver", make().A);

// a value of the enum type is not the enum object: its own properties are read, not a same-named member
enum L { length = "abc", x = "z" }
const lv: L = L.length;
console.log("enum value prop", lv.length, L.x.length);

// the enum object itself still folds
console.log("enum", E.A, E.B, E.C, S.X, K.P);
type Box = { A: E };
const casted = { A: E.C } as Box;
console.log("casted", casted.A);
const opt: { A?: E } = { A: E.B };
console.log("optional", opt.A, opt?.A);
