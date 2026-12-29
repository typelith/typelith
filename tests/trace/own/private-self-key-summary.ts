// A direct call of a non-static private / #private member passes the receiver as the first argument, which SEC_PARAMS does
// not list; the key summary must map arguments past it (fe/assemble/open-keys.ts), or a live getter / method is pruned.
// The getters and the method sit on an object literal: a class's non-@reflect accessor or method is not readable through a computed
// key; the class receiver `this` is read through its data field.
const vault = {
  n: 4,
  get payload(): number { return this.n * 3; },
  get label(): string { return "vault" + this.n; },
  get extra(): number { return this.n + 100; },
  ping(): number { return this.n + 1; },
};
class Reader {
  tag = 7;
  #get(k: string, box: Record<string, unknown>): unknown { return Reflect.get<unknown>(box, k); }
  private pget(note: string, box: Record<string, unknown>, k: string): unknown { return note + ":" + String(Reflect.get<unknown>(box, k)); }
  #self(k: string): unknown { return Reflect.get<unknown>(this as unknown as Record<string, unknown>, k); }
  private set via(k: string) { this.seen = Reflect.get<unknown>(this as unknown as Record<string, unknown>, k); }
  seen: unknown = undefined;
  run(v: object): unknown[] {
    const box = v as Record<string, unknown>;
    this.via = "tag";
    return [this.#get("payload", box), this.#get("label", box), this.pget("n", box, "extra"),
      this.#self("tag"), this.seen, typeof this.#get("ping", box)];
  }
}
console.log(new Reader().run(vault).join(","));
