export interface NetworkStatus {
  readonly internet: "validated" | "captive" | "limited" | "unknown" | "none";
  readonly metered: boolean | null;
}

export type * from "./operations.d.ts";
