// @deviation: #1 — lith checks bigint casts and closure arguments; Node erases their types.
function probe(label: string, f: () => unknown): void {
  try { console.log(label, typeof f()); }
  catch (e) { console.log(label, e instanceof TypeError); }
}
function wide(x: unknown): unknown { return x; }
probe("bigint", () => wide("bad") as bigint);
probe("literal", () => wide("bad") as 5n);
probe("nullable", () => wide("bad") as bigint | null);
probe("valid", () => wide(5n) as bigint);
probe("null", () => wide(null) as bigint | null);
const take = wide((x: bigint) => x) as (x: unknown) => unknown;
probe("string arg", () => take("bad"));
probe("number arg", () => take(5));
probe("object arg", () => take({}));
probe("bigint arg", () => take(5n));
