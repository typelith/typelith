// The runtime makes its errors through a static method of Error. A program finds no such member.
const statics = Error as unknown as Record<string, unknown>;
console.log("fromNative" in Error, "fromNative" in TypeError, Object.hasOwn(Error, "fromNative"), Reflect.has(Error, "fromNative"), statics["fromNative"]);
console.log("isError" in Error, Object.keys(Error).includes("fromNative"));
statics["fromNative"] = () => "mine";
console.log("fromNative" in Error, (statics["fromNative"] as () => string)());
