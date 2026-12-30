import { PlatformError } from "@lapisui/capability-types";
import type { ScheduleOptions, TaskEntry } from "../contract.d.ts";

export function validId(id: string): void {
  if (typeof id !== "string" || !id) throw new PlatformError("UNSUPPORTED_OPTION", "Missing task id");
}

export function jobOptions(options: ScheduleOptions = {}) {
  const { earliestStartMs: delay = 0, everyMs, network, charging = false, newMedia = false } = options;
  if (!Number.isFinite(delay) || delay < 0 || delay > Number.MAX_SAFE_INTEGER ||
      (everyMs !== undefined && (!Number.isFinite(everyMs) || everyMs < 900_000 || everyMs > Number.MAX_SAFE_INTEGER ||
        newMedia || options.earliestStartMs !== undefined)) ||
      (network !== undefined && network !== "any" && network !== "unmetered") ||
      typeof charging !== "boolean" || typeof newMedia !== "boolean") {
    throw new PlatformError("UNSUPPORTED_OPTION", "Invalid background job constraints");
  }
  // JobInfo.NETWORK_TYPE_NONE, ANY and UNMETERED.
  return { delay: BigInt(Math.ceil(delay)), period: BigInt(Math.ceil(everyMs ?? 0)),
    network: network === "any" ? 1 : network === "unmetered" ? 2 : 0, charging, media: newMedia };
}

export function taskEntry(module: object): TaskEntry {
  const values = module as Record<string, unknown>;
  const names = Object.keys(values);
  const functions = names.filter(name => typeof values[name] === "function");
  const name = names.includes("default") ? "default" : functions.length === 1 ? functions[0] : undefined;
  if (name === undefined || typeof values[name] !== "function") {
    throw new PlatformError("UNSUPPORTED_OPTION", "Expected a default task or one named function");
  }
  return values[name] as TaskEntry;
}
