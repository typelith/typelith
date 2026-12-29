// A private Xvfb: every script that needs one starts it here.
import { randomInt } from "node:crypto";
import { existsSync } from "node:fs";
import { spawnOwned } from "./owned.mjs";

/**
 * Starts `xvfb` on a free display; resolves once clients can connect. The caller ends `child`, which also ends with this process.
 *
 * The number is ours, high, and has no socket file yet. With -displayfd an Xvfb looks at no lock file, only at the abstract
 * sockets, and those are per network namespace: under `unshare -n` one that picks its own number takes 0, puts its socket in
 * the place of /tmp/.X11-unix/X0 and removes that when it ends. New programs then cannot reach the desktop of the user.
 */
export async function startXvfb({ xvfb = "Xvfb", screen = "800x600x24", args = [], env = process.env, detached = false, timeoutMs = 15_000 } = {}) {
  let timeouts = 0;
  for (let tries = 1; ; tries++) {
    let number;
    do number = randomInt(10000, 50000); while (existsSync(`/tmp/.X11-unix/X${number}`));
    // -displayfd tells when it is ready. Without -noreset it starts over when its last client leaves, and drops the one that comes meanwhile.
    const child = spawnOwned(xvfb, [`:${number}`, "-displayfd", "3", "-screen", "0", screen, "-nolisten", "tcp", "-noreset", ...args],
      { env, stdio: ["ignore", "ignore", "ignore", "pipe"], detached });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    try {
      const ready = await new Promise((resolve, reject) => {
        let text = "";
        child.stdio[3].on("data", (d) => { text += d; if (!timedOut && text.includes("\n")) resolve(true); });
        child.once("error", reject);
        child.once("exit", () => resolve(false));
      });
      if (ready) return { child, display: `:${number}` };
      if (timedOut) timeouts++;
      if (tries === 5) {
        if (!timeouts) throw new Error(`Xvfb exited before it was ready, ${tries} times`);
        throw new Error(`Xvfb timed out before it was ready, ${timeouts} times (${timeoutMs} ms each), ${tries - timeouts} early exits`);
      }
    } catch (e) {
      child.kill();
      throw e;
    } finally {
      clearTimeout(timer);
      child.stdio[3]?.destroy();
    }
  }
}
