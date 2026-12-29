class Example {
  "#x" = 42;
  #x = 7;
  getPriv(): number { return this.#x; }
  bump(): void { this.#x++; }
  "#method"(): number { return this["#x"]; }
}
const obj = new Example();
console.log(Object.keys(obj).join(","), Reflect.get<number>(obj, "#x"), obj.getPriv());
obj["#x"] = 9;
obj.bump();
console.log(obj["#method"](), obj.getPriv(), JSON.stringify(obj));
export {};
