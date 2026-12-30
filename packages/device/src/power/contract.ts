import type { Lease } from "@lapisui/capability-types";

export interface PowerStatus {
  readonly batteryLevel: number | null;
  readonly charging: boolean | null;
  readonly thermal: "nominal" | "fair" | "serious" | "critical" | "unknown";
}
export interface WakeLock extends Lease {
  readonly released: Promise<"closed" | "revoked" | "lost">;
}

export type * from "./operations.d.ts";
