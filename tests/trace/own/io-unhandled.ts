// @deviation: #48 — The uncaught report line is formatted unlike Node.
// A failed read that nobody handles is an unhandled rejection.
import * as fs from "lith:fs";
async function main(): Promise<void> {
  const text = await fs.readFile("out/tmp/io-unhandled/missing.txt");
  console.log(text);
}
main();
