// A redirected (non-tty) stdout holds a partial line in the runtime buffer; spawnSync with an inherited
// stdout must flush it first, so the order is parent, child, parent (Node writes synchronously, same order).
import { spawnSync, stdout } from "lith:process";

async function main() {
  const writer = stdout().getWriter();
  await writer.write(new TextEncoder().encode("parent-before|"));
  await writer.write(new Uint8Array(0));
  const r = spawnSync("sh", ["-c", "printf 'child-sync|'"], { stdio: "inherit" });
  await writer.write(new TextEncoder().encode("parent-after-" + String(r.status)));
  await writer.close();
}
main();
