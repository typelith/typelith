// cycle-a's binding is not initialized yet: the error message uses the name this module imported it as
import { outer as seen, inner } from "./cycle-a";
export function report(tag: string): void {
  for (const read of [() => seen, () => inner]) {
    try { console.log(tag, read()); }
    catch (e) { console.log(tag, (e as Error).name, (e as Error).message); }
  }
}
report("before");
