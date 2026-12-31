// A key that the compiler cannot know, written to a new object: what the name hides is what a read finds.
class Counter { n = 1; bump(): number { return 2; } }
class Other { own = 1; }
class Late extends Other { bump(): number { return 1; } }
interface Bumps { bump(): number }
function fill<T extends object>(o: T, key: string, value: unknown): T { (o as Record<string, unknown>)[key] = value; return o; }
const of = (...parts: string[]): string => parts.join("");
const viaView = (b: Bumps): number => b.bump();
const either = (b: Counter | Bumps): number => b.bump();
const other = fill(new Other(), of("bu", "mp"), () => 8) as unknown as Bumps;
console.log(other.bump(), viaView(other), either(other));
// names that every object has
const text = fill(new Other(), of("to", "String"), () => "mine");
console.log((text as unknown as { toString(): string }).toString(), String(text), `${text}`, String(new Late().bump()));
const has = fill(new Other(), of("hasOwn", "Property"), () => "asked");
console.log((has as unknown as { hasOwnProperty(k: string): unknown }).hasOwnProperty("own"));
// errors
const error = fill(new RangeError("text"), of("sta", "tus"), 404);
console.log((error as unknown as { status: number }).status, error.toString(), String(error));
