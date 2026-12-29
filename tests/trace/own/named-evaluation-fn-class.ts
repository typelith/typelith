// NamedEvaluation: an anonymous function or class gets the name of the position it initializes (function and class
// alike). Variable / assignment / property / default positions, with the type-only wrappers `as`, `satisfies`, `!`.
type Ctor = new () => object;
type Fn = () => number;

const fnConst = (): number => 1;
const clsConst = class {};
let fnLet: Fn = (): number => 1;
let clsLet: Ctor = class {};
const fnWrapped = ((): number => 2) as Fn;
const clsWrapped = (class {}) as Ctor;
const fnSat = ((): number => 3) satisfies Fn;
const clsSat = (class {}) satisfies Ctor;
const fnNonNull = (((): number => 4) as Fn | null)!;
const clsNonNull = ((class {}) as Ctor | null)!;
console.log(fnConst.name, clsConst.name, fnLet.name, clsLet.name);
console.log(fnWrapped.name, clsWrapped.name, fnSat.name, clsSat.name, fnNonNull.name, clsNonNull.name);

let fnAssign: Fn = fnConst;
let clsAssign: Ctor = clsConst;
fnAssign = (): number => 5;
clsAssign = class {};
console.log(fnAssign.name, clsAssign.name);
let fnOr: Fn | null = null;
let clsOr: Ctor | null = null;
fnOr ||= (): number => 6;
clsOr ||= class {};
let fnAnd: Fn | null = fnConst;
let clsAnd: Ctor | null = clsConst;
fnAnd &&= (): number => 7;
clsAnd &&= class {};
let fnNull: Fn | null = null;
let clsNull: Ctor | null = null;
fnNull ??= (): number => 8;
clsNull ??= class {};
console.log(fnOr.name, clsOr.name, fnAnd.name, clsAnd.name, fnNull.name, clsNull.name);

const holder = {
  fnProp: (): number => 9,
  clsProp: class {},
  "str key": (): number => 10,
  "str cls": class {},
  [`k${1}`]: class {},
};
console.log(holder.fnProp.name, holder.clsProp.name, holder["str key"].name, holder["str cls"].name);

class Fields {
  static fnField: Fn = (): number => 11;
  static clsField: Ctor = class {};
  fnInst: Fn = (): number => 12;
  clsInst: Ctor = class {};
}
const fields = new Fields();
console.log(Fields.fnField.name, Fields.clsField.name, fields.fnInst.name, fields.clsInst.name);

function withDefaults(f: Fn = (): number => 13, c: Ctor = class {}): string {
  return f.name + "/" + c.name;
}
console.log(withDefaults());
const { df = (): number => 14, dc = class {} }: { df?: Fn; dc?: Ctor } = {};
console.log(df.name, dc.name);
const [af = (): number => 15]: Fn[] = [];
const [ac = class {}]: Ctor[] = [];
console.log(af.name, ac.name);

const named = function own(): number { return 16; };
const namedCls = class Own {};
console.log(named.name, namedCls.name);
console.log(((): number => 17).name === "", (class {}).name === "");
