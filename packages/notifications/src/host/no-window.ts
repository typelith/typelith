// The checker falls back to this module when the optional peer is absent.
import type { UserAction } from "@lapisui/capability-types";

export interface ActiveWindow {
  activate(action?: UserAction): Promise<void>;
}

export function activeWindow(): ActiveWindow | undefined { return undefined; }
export function windowClosing(_win?: ActiveWindow): AbortSignal | undefined { return undefined; }
