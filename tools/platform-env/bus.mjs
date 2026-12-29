// A private message bus for tests: a real dbus-daemon on the socket <dir>/bus.
import { writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { spawnOwned } from "./owned.mjs";

const listening = path => new Promise(done => {
  const socket = createConnection(path);
  socket.once("connect", () => { socket.destroy(); done(true); });
  socket.once("error", () => done(false));
});

/**
 * Starts `daemon` as a bus of `type` and returns { child, address } once it takes connections. The daemon makes its
 * socket's file (`bind`) a moment before it listens: a program started as soon as the file is there can be refused on a
 * busy machine. `options` are those of `spawn`. A bus that does not come up is ended here.
 */
export async function startBus(daemon, dir, { type = "session", ...options } = {}) {
  const sock = join(dir, "bus"), conf = join(dir, "bus.conf"), address = `unix:path=${sock}`;
  writeFileSync(conf, `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>${type}</type><listen>${address}</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>`);
  const child = spawnOwned(daemon, ["--nofork", `--config-file=${conf}`], { stdio: "ignore", ...options });
  let failed;
  child.on("error", error => { failed = error; });
  const deadline = Date.now() + 20000;
  while (!await listening(sock)) {
    if (failed !== undefined || child.exitCode !== null || child.signalCode !== null || Date.now() > deadline) {
      child.kill();
      throw new Error(`dbus-daemon does not listen on ${sock}`, { cause: failed });
    }
    await new Promise(r => setTimeout(r, 20));
  }
  return { child, address };
}
