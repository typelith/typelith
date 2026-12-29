// How busy the machine is, for a report of something that took too long. Elsewhere than on Linux only the load is known.
import { readFileSync } from "node:fs";
import { loadavg } from "node:os";

/** Percent of the last 10 s in which every process that could run waited for the disk; undefined when the kernel does not say. */
export function ioPressure(read = () => readFileSync("/proc/pressure/io", "utf8")) {
  let text;
  try { text = read(); } catch { return undefined; } // not Linux, or a kernel without PSI
  const full = /^full avg10=([\d.]+)/m.exec(text);
  return full ? Number(full[1]) : undefined;
}

/** `{ load, io }`: the load average of the last minute and `ioPressure()`. */
export function machineLoad() {
  return { load: loadavg()[0], io: ioPressure() };
}
