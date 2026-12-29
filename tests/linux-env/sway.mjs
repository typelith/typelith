// A private headless sway: the Wayland session of the tests. It takes its runtime directory from the caller and never sees the user's.
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { spawnOwned } from "../../tools/platform-env/owned.mjs";

/** Starts `sway` in `env` (its XDG_RUNTIME_DIR is a private directory) with the text of a configuration; resolves once clients can
 *  connect. `env` in the result is what a client needs on top: WAYLAND_DISPLAY and SWAYSOCK (for swaymsg). */
export async function startSway(sway, env, config = "") {
  const dir = env.XDG_RUNTIME_DIR, file = join(dir, "sway.conf"), socket = join(dir, "sway.sock");
  writeFileSync(file, config);
  const child = spawnOwned(sway, ["-c", file], {
    env: { ...env, SWAYSOCK: socket, WLR_BACKENDS: "headless", WLR_LIBINPUT_NO_DEVICES: "1", WLR_RENDERER: "pixman" },
    stdio: "ignore", detached: true,
  });
  const deadline = Date.now() + 20000;
  for (;;) {
    const display = readdirSync(dir).find((n) => n.startsWith("wayland-") && !n.endsWith(".lock"));
    if (display !== undefined && existsSync(socket)) return { child, env: { WAYLAND_DISPLAY: display, SWAYSOCK: socket } };
    if (child.exitCode !== null || Date.now() > deadline) {
      child.kill();
      throw new Error("sway did not create its sockets");
    }
    await sleep(25);
  }
}
