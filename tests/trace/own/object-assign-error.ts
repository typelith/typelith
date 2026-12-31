// Object.assign puts members on an error that its type does not have; an interface that extends Error reads them.
interface Failure extends Error { code: string; status?: number }
class Missing extends Error { path = "/"; override name = "Missing"; }
const show = (what: string, f: () => never): void => {
  try { f(); } catch (e) {
    const failure = e as Failure;
    console.log(what, failure.name, failure.message, failure.code, failure.status, String(failure), e instanceof Error, e instanceof TypeError, e instanceof Missing);
    console.log(Object.keys(failure).join(), JSON.stringify(failure), { ...failure });
  }
};
show("Error", () => { throw Object.assign(new Error("a"), { code: "E_A", status: 404 }); });
show("TypeError", () => { throw Object.assign(new TypeError("b"), { code: "E_B" }, { status: 1 }); });
show("subclass", () => { throw Object.assign(new Missing("c"), { code: "E_C", path: "/c" }); });
show("name", () => { throw Object.assign(new Error("d"), { name: "Named", code: "E_D" }); });
show("later source wins", () => { throw Object.assign(new RangeError("e"), { code: "first" }, { code: "last" }); });

const given = new Error("f"), same: Error = Object.assign(given, { code: "E_F" });
console.log(same === given, (given as Failure).code, "code" in given, "status" in given);
const optional: { status?: number } = {};
console.log("status" in Object.assign(new Error("g"), optional));
const stack = Object.assign(new Error("h"), { stack: "no frames", cause: 7 });
console.log(stack.stack, stack.cause, new Error("plain").name, Object.keys(new Error("plain")).length);
