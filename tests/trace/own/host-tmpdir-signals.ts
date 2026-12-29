// Host gaps for the self-hosted driver: mkdtempSync, tmpdir, signal numbers.
import { existsSync, mkdtempSync, rmSync, statSync } from "lith:fs";
import { platform, signalNumber, tmpdir } from "lith:process";

const tmp = tmpdir();
console.log(tmp.length > 0, tmp === "/" || !tmp.endsWith("/"), existsSync(tmp));

const prefix = tmp + "/lith-mkdtemp-";
const a = mkdtempSync(prefix);
const b = mkdtempSync(prefix);
console.log(a.startsWith(prefix), a.length === prefix.length + 6, a !== b);
console.log(existsSync(a), statSync(a)!.isDirectory(), existsSync(b));
rmSync(a, { recursive: true });
rmSync(b, { recursive: true });
console.log(existsSync(a), existsSync(b));
try {
  mkdtempSync(tmp + "/lith-missing-parent-dir/x-");
  console.log("created");
} catch (e) {
  console.log("missing parent throws", e instanceof Error);
}

console.log(signalNumber("SIGHUP"), signalNumber("SIGINT"), signalNumber("SIGKILL"), signalNumber("SIGTERM"), signalNumber("SIGSEGV"));
console.log(signalNumber("SIGUSR1") === (platform === "darwin" ? 30 : 10), signalNumber("SIGCHLD") === (platform === "darwin" ? 20 : 17));
console.log(signalNumber("SIGNOPE"), signalNumber("sigterm"));
