// Closing the stdout writer flushes its partial line; a child that inherits stdout afterwards (spawnSync)
// then comes strictly after it, and the closed writer rejects further writes.
import { spawnSync, stdout } from "lith:process";

async function main() {
  const writer = stdout().getWriter();
  await writer.write(new TextEncoder().encode("parent-"));
  await writer.close();
  spawnSync("sh", ["-c", "printf 'child|'"], { stdio: "inherit" });
  let rejected = false;
  try { await writer.write(new TextEncoder().encode("late")); } catch { rejected = true; }
  const next = stdout().getWriter();
  await next.write(new TextEncoder().encode("rejected=" + String(rejected) + "\n"));
  await next.close();
}
main();
