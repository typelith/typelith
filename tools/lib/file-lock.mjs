// One process of this checkout at a time: the others wait. The lock goes with its process. Windows has no flock, so there two runs do
// the work twice; macOS has the call but not the command.
import { spawnSync } from "node:child_process";
import { closeSync, openSync } from "node:fs";

/** Waits for the lock and keeps it until the returned function is called or the process ends. */
export function holdLock(path) {
  const fd = openSync(path, "a");
  if (process.platform !== "win32") {
    const [command, ...args] = process.platform === "darwin" ? ["/usr/bin/perl", "-e", 'open(my $f, ">&=", 3) or die "open: $!"; flock($f, 2) or die "flock: $!"'] : ["flock", "-x", "3"];
    const lock = spawnSync(command, args, { stdio: ["ignore", "ignore", "inherit", fd] });
    if (lock.status !== 0) {
      closeSync(fd);
      throw lock.error ?? new Error(`the lock ${path} failed: ${lock.status}`);
    }
  }
  return () => closeSync(fd);
}

export function withLock(path, run) {
  const release = holdLock(path);
  try { return run(); } finally { release(); }
}
