// Host facts use the same platform names, environment and signal numbers as lith:process.
import { Os } from "lith:internal:system";
import { arch as hostArch, platform as hostPlatform, availableParallelism as parallelism, env, tmpdir as temporaryDirectory } from "./process.js";

export function platform(): string { return hostPlatform; }
export function arch(): string { return hostArch; }
export function availableParallelism(): number { return parallelism(); }
export function tmpdir(): string { return temporaryDirectory(); }
// Windows has no HOME of its own: a shell that sets one (Git Bash) does not move the profile.
export function homedir(): string { return env[hostPlatform === "win32" ? "USERPROFILE" : "HOME"] ?? Os.homeDirectory(); }
export function hostname(): string { return Os.hostName(); }
export function totalmem(): number { return Os.totalMemory(); }
export function freemem(): number { return Os.freeMemory(); }
export function uptime(): number { return Os.uptime(); }

export const EOL = hostPlatform === "win32" ? "\r\n" : "\n";

export interface Constants {
  readonly signals: Readonly<Record<string, number>>;
}

function systemConstants(): Constants {
  const signals: Record<string, number> = {};
  for (const name of Os.signalNames()) signals[name] = Os.signalNumber(name)!;
  return { signals };
}

export const constants: Constants = systemConstants();
