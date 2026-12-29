// Symbol.toStringTag on plain objects (getter and computed data property),
// non-string tags ignored, interaction with own toString(), throwing getter,
// and Object.prototype.toString.call/apply/bind on primitives and objects.

let getterCalls = 0;
const plainGetter = {
  label: "Dyn",
  get [Symbol.toStringTag](): string {
    getterCalls += 1;
    return `${this.label}#${getterCalls}`;
  },
};
console.log("getter String:", String(plainGetter));
console.log("getter tpl:", `${plainGetter}`);
console.log("getter add:", "" + plainGetter);
console.log("getter O.p.tS:", Object.prototype.toString.call(plainGetter));
console.log("getter calls:", getterCalls);

const plainData = { [Symbol.toStringTag]: "PlainTag", a: 1 };
console.log("data:", String(plainData), `${plainData}`, "" + plainData, Object.prototype.toString.call(plainData));
console.log("data keys:", Object.keys(plainData).join(","));

const badNum = { [Symbol.toStringTag]: 42 };
const badBool = { [Symbol.toStringTag]: true };
const badNull = { [Symbol.toStringTag]: null };
const badUndef = { [Symbol.toStringTag]: undefined };
const badObj = { [Symbol.toStringTag]: {} };
const badBig = { [Symbol.toStringTag]: 1n };
const badGetter = { get [Symbol.toStringTag](): unknown { return 99; } };
console.log(
  "non-string:",
  String(badNum),
  String(badBool),
  String(badNull),
  String(badUndef),
  String(badObj),
  String(badBig),
  String(badGetter),
);
console.log(
  "non-string O.p.tS:",
  Object.prototype.toString.call(badNum),
  Object.prototype.toString.call(badNull),
  Object.prototype.toString.call(badGetter),
);

let bothTagCalls = 0;
const withToString = {
  get [Symbol.toStringTag](): string {
    bothTagCalls += 1;
    return "TagOnly";
  },
  toString(): string {
    return "custom-toString";
  },
};
console.log("both String/tpl:", String(withToString), `${withToString}`, "tagCalls:", bothTagCalls);
console.log("both O.p.tS:", Object.prototype.toString.call(withToString), "tagCalls:", bothTagCalls);

const throwing = {
  get [Symbol.toStringTag](): string {
    throw new RangeError("tag-boom");
  },
};
for (const mode of ["String", "tpl", "call"]) {
  try {
    if (mode === "String") String(throwing);
    else if (mode === "tpl") `${throwing}`;
    else Object.prototype.toString.call(throwing);
    console.log("throw", mode, "missed");
  } catch (e) {
    console.log("throw", mode, e instanceof RangeError, e instanceof Error ? e.message : "");
  }
}

const toStr = Object.prototype.toString;
const boundPlain = toStr.bind(plainData);
console.log(
  "prims:",
  toStr.call(undefined),
  toStr.call(null),
  toStr.call(false),
  toStr.call(7),
  toStr.call("abc"),
  toStr.call(2n),
);
console.log(
  "builtins:",
  toStr.call([1, 2]),
  toStr.call(() => 1),
  toStr.call({}),
  toStr.apply(plainData, []),
  boundPlain(),
  Object.prototype.toString(),
);
