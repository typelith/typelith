// `this` in static methods / accessors / arrows refers to the class (static fields, methods, #private).
class Registry {
  static count = 0;
  static #secret = 7;
  static names: string[] = [];
  static add(n: string): number {
    this.names.push(n);
    this.count++;
    this.count += 1;
    return this.size() + this.#secret;
  }
  static size(): number {
    return this.names.length;
  }
  static get total(): number {
    return this.count * 10;
  }
  static report(): string {
    const f = (): string => `${this.names.join(",")}:${this.total}`;
    return f();
  }
}
console.log(Registry.add("a"), Registry.add("b"), Registry.report());
