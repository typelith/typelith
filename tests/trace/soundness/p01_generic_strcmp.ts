// Soundness probe p01_generic_strcmp. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
function lt<T extends string>(a: T, b: T): boolean { return a < b; }
type Id = string & { readonly __b: "id" };
function mk(s: string): Id { return s as Id; }
const x = mk("a"), y = mk("b");
console.log(lt("a", "b"), x < y);
