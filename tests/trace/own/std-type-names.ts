// The type names of the standard library that have no code: string mappings, NoInfer, ThisType, Intl.LocalesArgument.
type Verb = "get" | "set";
type Shout = Uppercase<Verb>;
type Accessor = `${Verb}${Capitalize<"name">}`;
const shouts: Shout[] = ["GET", "SET"];
const accessors: Accessor[] = ["getName", "setName"];
const quiet: Lowercase<"ABC"> = "abc";
const small: Uncapitalize<"Name"> = "name";
console.log(shouts, accessors, quiet, small);

const table: Record<Uppercase<Verb>, number> = { GET: 1, SET: 2 };
console.log(table.GET + table.SET);

function pick<T extends string>(all: T[], fallback: NoInfer<T>): T {
  return all.length > 0 ? all[0]! : fallback;
}
console.log(pick(["a", "b"], "b"), pick<string>([], "none"));
const shape: NoInfer<{ n: number }> = { n: 4 };
console.log(shape.n, shape);

interface Methods extends ThisType<{ n: number }> { size: number }
const m: Methods = { size: 3 };
console.log(m);

function money(n: number, locales?: Intl.LocalesArgument): string {
  return n.toLocaleString(locales);
}
console.log(money(1234.5, "en-US"), money(1234.5, ["en-US"]));
