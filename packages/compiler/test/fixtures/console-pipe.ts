import { existsSync } from "lith:fs";
import { sleepSync, stdout } from "lith:process";

const writer = stdout().getWriter();
await writer.write(new TextEncoder().encode("partial"));
console.warn("waiting");
function waitFor(file: string): void {
  for (let i = 0; i < 3000; i++) {
    if (existsSync(file)) return;
    sleepSync(10);
  }
  throw new Error("parent never acknowledged " + file);
}
waitFor("continue");
console.log(" line");
waitFor("received");
console.log("done");
