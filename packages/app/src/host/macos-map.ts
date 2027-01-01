import type { AppInfo, AutostartStatus, Locale } from "../contract.d.ts";

export function packaging(bundled: boolean, container?: string): AppInfo["packaging"] {
  return container ? "sandbox" : bundled ? "bundle" : "bare";
}

export function measurementOf(identifier: string): Locale["measurementSystem"] {
  switch (identifier) {
    case "ussystem": return "us";
    case "uksystem": return "uk";
    case "metric": return "metric";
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

/** A login item waiting for approval cannot start the application. */
export function loginStatus(state: "enabled" | "notRegistered" | "requiresApproval" | "notFound"): AutostartStatus {
  switch (state) {
    case "enabled": return "enabled";
    case "notFound": return "unsupported";
    case "requiresApproval": case "notRegistered": return "disabled";
  }
}
