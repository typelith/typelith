// The checker falls back to this module when the optional peer is absent.
import type { UserAction } from "@lapisui/capability-types";

export interface WindowLifecycle {
  readonly mounted: boolean;
  activate(action: UserAction): boolean;
  observe(handler: (event: { type: string }) => void): void;
}

export function currentLifecycle(): WindowLifecycle | undefined { return undefined; }
