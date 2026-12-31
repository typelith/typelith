// Own properties of an error of a Worker that have the names of methods: the parent finds the property, and no method of the same name.
import { Worker } from "lith:worker";

class Described extends Error { describe(): string { return "a method"; } }
interface Describes { describe(): string }
const describe = (e: Describes): string => e.describe();
const either = (e: Described | Describes): string => e.describe();
const attempt = (f: () => unknown): string => { try { return String(f()); } catch (e) { return (e as Error).name; } };
for (const name of ["object", "other class"]) {
  const worker = new Worker(new URL("./throws.ts", import.meta.url), { workerData: name });
  worker.on("error", value => {
    if (!(value instanceof Error)) { console.log(name, "no error", typeof value); return; }
    const e: Error = value, names = value as unknown as { describe?: unknown; valueOf: unknown; hasOwnProperty: unknown };
    console.log(name, e.name, e.message, Object.keys(e).join(), names.describe, name === "object" ? [names.valueOf, names.hasOwnProperty].join() : "");
    console.log(e.toString(), String(e), `${e}`);
    console.log(attempt(() => describe(value as unknown as Describes)), attempt(() => either(value as unknown as Describes)));
  });
  await new Promise<void>(resolve => { worker.on("exit", () => { resolve(); }); });
}
// the objects of the parent keep their methods
const own = new Described("here");
console.log(own.describe(), describe(own), either(own), own.toString());
