// The members of an error under a key that is known only at run time, as in a loop that copies properties to it.
const put = (o: object, key: string, value: unknown): void => { (o as Record<string, unknown>)[key] = value; };
const get = (o: object, key: string): unknown => (o as Record<string, unknown>)[key];
class Missing extends Error { path = "/"; }

for (const make of [() => new Error("text"), () => new TypeError("text"), () => new Missing("text"), () => new Error()]) {
  for (const [key, value] of [["name", "Named"], ["message", "changed"], ["stack", "no frames"], ["cause", 7], ["code", "E_X"]] as const) {
    const error = make();
    put(error, key, value);
    console.log(key, get(error, key), error.name, error.toString(), String(error));
    if (key !== "message" && key !== "cause") console.log(Object.keys(error).join(), JSON.stringify(error)); // these two: deviation #52
  }
}
const extra: Record<string, unknown> = { name: "Copied", status: 404, stack: "gone" };
const error = new RangeError("text");
for (const key in extra) put(error, key, extra[key]);
console.log(error.name, error.stack, get(error, "status"), `${error}`, new RangeError("text").name);
const named = new Error("text");
put(named, "name", "First"); put(named, "name", "Second"); named.name += "!";
console.log(named.name, Object.hasOwn(named, "name"), Object.hasOwn(new Error("text"), "name"));
