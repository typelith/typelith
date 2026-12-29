// NetworkManager enum values → the @lapisui/device/network contract (linux.ts; unit-tested without a bus).
import type * as Contract from "../../network/contract.ts";

/** NMConnectivityState → internet. FULL is NetworkManager's guess unless its connectivity check ran. */
export function internetOf(state: number, checked: boolean): Contract.NetworkStatus["internet"] {
  switch (state) {
    case 1: return "none";
    case 2: return "captive";
    case 3: return "limited";
    case 4: return checked ? "validated" : "unknown";
    default: return "unknown";
  }
}

/** NMMetered → metered (YES / GUESS_YES, NO / GUESS_NO; UNKNOWN → null). */
export function meteredOf(value: number): boolean | null {
  switch (value) {
    case 1: case 3: return true;
    case 2: case 4: return false;
    default: return null;
  }
}
