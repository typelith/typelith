import { PlatformError } from "@lapisui/capability-types";
import type { AppInfo, AutostartStatus, Locale } from "../contract.d.ts";

export function packaging(bundled: boolean, container?: string): AppInfo["packaging"] {
  return container ? "sandbox" : bundled ? "bundle" : "bare";
}

/** Maps NSLocaleMeasurementSystem values directly to contract measurement systems. */
export function measurementOf(value: string): Locale["measurementSystem"] {
  switch (value) {
    case "U.S.": return "us";
    case "U.K.": return "uk";
    case "Metric": return "metric";
    default: return null;
  }
}

export interface Launch { args: string[]; from: string }

/** A socket is open to other programs of this user. Never trust a peer to speak our protocol. */
export function parseLaunch(text: string): Launch | undefined {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return undefined; }
  if (!value || typeof value !== "object") return undefined;
  const { args, from } = value as Partial<Launch>;
  if (!Array.isArray(args) || !args.every(arg => typeof arg === "string")) return undefined;
  if (typeof from !== "string" || !from.startsWith("/") || from.includes("\0")) return undefined;
  return { args, from };
}

/** Maps SMAppServiceStatus values directly to contract AutostartStatus. A login item waiting for approval cannot start the application. */
export function loginStatus(status: bigint): AutostartStatus {
  switch (status) {
    case 1n: return "enabled";     // SMAppServiceStatusEnabled
    case 0n:                       // SMAppServiceStatusNotRegistered
    case 2n: return "disabled";    // SMAppServiceStatusRequiresApproval
    case 3n: return "unsupported"; // SMAppServiceStatusNotFound
    default: throw new PlatformError("UNSUPPORTED_OS", "unknown SMAppServiceStatus");
  }
}
