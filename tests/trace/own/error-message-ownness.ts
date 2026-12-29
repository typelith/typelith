// An Error's `message` and `cause` are own properties exactly when JS makes them own (and not enumerable);
// `name` is never own on a constructed error, it reads the prototype-level default of its class.
function show(label: string, e: Error): void {
  console.log(
    label,
    Object.hasOwn(e, "message"), Object.hasOwn(e, "cause"), Object.hasOwn(e, "name"),
    "message" in e, "cause" in e, "name" in e,
    JSON.stringify(e.message), e.cause, e.name,
    Object.keys(e).length, JSON.stringify(e),
  );
}
show("none", new Error());
show("undef", new Error(undefined));
show("empty", new Error(""));
show("msg", new Error("m"));
show("cause-undef", new Error("m", { cause: undefined }));
show("cause-val", new Error("m", { cause: 7 }));
show("no-cause-key", new Error("m", {}));
show("cause-only", new Error(undefined, { cause: "c" }));
show("type", new TypeError("t"));
show("range", new RangeError());
show("syntax", new SyntaxError("s", { cause: 1 }));
show("reference", new ReferenceError("r"));
show("eval", new EvalError());
show("uri", new URIError("u"));

// Reflect and Object views
const e = new Error("x");
console.log(Reflect.has(e, "message"), Reflect.has(e, "name"), Reflect.get<string>(e, "message"), Reflect.get<string>(e, "name"));
console.log(Object.keys(e), Object.values(e), Object.entries(e).length);
const bare = new Error();
console.log(Reflect.has(bare, "message"), JSON.stringify(Reflect.get<string>(bare, "message")), Reflect.get<unknown>(bare, "cause"));
console.log(String(new Error("a")), String(new TypeError()), new RangeError("b").toString());

// Writing creates the own property.
const w = new Error();
w.name = "Custom";
console.log(Object.hasOwn(w, "name"), Object.keys(w), JSON.stringify(w), String(w));
const w2 = new Error("m1");
w2.message = "m2";
console.log(Object.hasOwn(w2, "message"), w2.message, String(w2));
