// SpawnAsync with an inherited stdout flushes the isolate's partial-line buffer before the child starts.
import { spawnAsync, stdout } from "lith:process";

async function main() {
  const writer = stdout().getWriter();
  await writer.write(new TextEncoder().encode("parent-before|"));
  await writer.write(new Uint8Array(0));
  const r = await spawnAsync("sh", ["-c", "printf 'child-async|'"], { stdio: "inherit" });
  await writer.write(new TextEncoder().encode("parent-after-" + String(r.status)));
  await writer.close();
}
main();
