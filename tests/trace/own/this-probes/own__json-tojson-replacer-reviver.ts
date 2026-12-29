// The dynamic-`this` probes split out of json-tojson-replacer-reviver.ts (a replacer with a `this` parameter);
console.log(JSON.stringify([1, "two", { three: 3 }], function (this: unknown, key: string, value: unknown): unknown {
  if (key === "") return value;
  if (typeof value === "string") return undefined;
  return value;
}));
export {};
