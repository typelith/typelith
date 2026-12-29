function check(a: unknown[]): void {
  const key = ["ta", "g"].join("");
  console.log(Object.keys(a).join(","), Reflect.has(a, key), Object.hasOwn(a, key));
  console.log(Reflect.set(a, key, 7), Reflect.set(a, "empty", undefined), Reflect.set(a, "01", "named"));
  console.log(Reflect.set(a, "tag", 8), Reflect.get<number>(a, key), Reflect.get<string>(a, "01"));
  console.log(Object.keys(a).join(","), Reflect.ownKeys(a).join(","), Object.values(a).join(","));
  console.log(Object.hasOwn(a, "empty"), "empty" in a, Reflect.has(a, "empty"), Reflect.get<unknown>(a, "empty"));
  const copy = { ...a as object };
  console.log(Object.keys(copy).join(","), Reflect.get<number>(copy, key));
  console.log(Reflect.deleteProperty(a, key), Reflect.has(a, key), Reflect.get<unknown>(a, key));
  Object.freeze(a);
  console.log(Reflect.set(a, key, 9), Reflect.deleteProperty(a, "01"));
}
check([1, 2]);
check(["first"]);
