// A server that a test starts ends with the test, also when the test is killed and can end nothing itself.
import { spawn } from "node:child_process";

/** `spawn`, and on Linux the kernel ends the process (SIGTERM) when the thread that started it is gone: call it from the main thread.
 * The process is `command` itself, with the pid of the child. setpriv is in util-linux. */
export function spawnOwned(command, args, options) {
  return process.platform === "linux" ? spawn("setpriv", ["--pdeathsig", "TERM", "--", command, ...args], options) : spawn(command, args, options);
}
