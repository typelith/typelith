// The Linux cases that need a display server or desktop services, which the Node and cargo tests skip.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { run } from "./shared.mjs";

export const suites = {
  "product/linux-real": () => {
    const environment = join(process.env.LITH_LINUX_DESKTOP ?? join(homedir(), "toolchains/linux-desktop"), "linux-desktop-env.sh");
    if (process.platform !== "linux" || !existsSync(environment)) return { ok: false, notRun: true, why: `NOT RUN: no ${environment} (tools/platform-env/linux-desktop.sh)` };
    // Without a set of its own the script takes the last CPUs of the machine, which are not ours
    const cpus = /^Cpus_allowed_list:\s*(\S+)/m.exec(readFileSync("/proc/self/status", "utf8"))[1];
    return run("bash", ["tests/linux-env/real.sh"], { LITH_REAL_CPUS: cpus });
  },
};
