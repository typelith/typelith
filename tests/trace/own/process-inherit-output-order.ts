// Redirected stdout must flush its runtime buffer before a child inherits the descriptor.
// Node reference: spawn from node:child_process, with exited supplied by its close event.
import { spawn } from "lith:process";
import { stdout } from "lith:process";

async function main() {
  const writer = stdout().getWriter();
  await writer.write(new TextEncoder().encode("parent without newline|"));
  // Keep the JS queue barrier: the native spawn must also flush the runtime buffer.
  await writer.write(new Uint8Array(0));
  const child = spawn("sh", ["-c", "printf 'child without newline|'"], { stdio: "inherit" });
  await child.exited;
  await writer.write(new TextEncoder().encode("parent after child"));
  await writer.close();
}
main();
