// static #private: fields, accessors, methods and `#x in o`; the brand is the class itself (through a subclass, or with this being a subclass, throws TypeError),
// the receiver is still evaluated (side effects kept)
class C {
  static #count = 0;
  static #log: string[] = [];
  static get #g(): number { return C.#count * 10; }
  static set #s(v: number) { C.#count = v; }
  static #m(k: number): number { return k + C.#count; }
  static #tm(): string { return "tm:" + this.name; }
  static bump(): number { C.#s = C.#count + 1; return C.#g; }
  static viaThis(): number { return this.#m(1); }
  static callThis(): string { return this.#tm(); }
  static has(o: unknown): boolean { return #count in (o as object); }
  static touch(get: () => typeof C): number { return get().#m(100); }
  static write(get: () => typeof C, v: number): number { get().#s = v; return C.#count; }
  static log(s: string): void { C.#log.push(s); }
  static dump(): string { return C.#log.join(","); }
}
class Sub extends C {}
console.log(C.bump(), C.bump(), C.viaThis(), C.callThis(), C.has(C), C.has(Sub), C.has({}));
console.log(C.touch(() => { C.log("touch"); return C; }), C.write(() => { C.log("write"); return C; }, 7), C.dump());
try { Sub.viaThis(); console.log("no throw"); } catch (e) { console.log(e instanceof TypeError); }
try { Sub.callThis(); console.log("no throw"); } catch (e) { console.log(e instanceof TypeError); }
try { C.touch(() => Sub); console.log("no throw"); } catch (e) { console.log(e instanceof TypeError); }
