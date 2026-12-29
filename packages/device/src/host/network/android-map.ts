// NetworkCapabilities of the default network → the @lapisui/device/network contract (android.ts; unit-tested without a device).
import type * as Contract from "../../network/contract.ts";

/** NetworkCapabilities.NET_CAPABILITY_*: the values are API constants (javac inlines them), read with hasCapability. */
export const NET_CAPABILITY = { INTERNET: 12, NOT_METERED: 11, VALIDATED: 16, CAPTIVE_PORTAL: 17 } as const;

export interface Capabilities {
  readonly internet: boolean;
  readonly validated: boolean;
  readonly captive: boolean;
  readonly notMetered: boolean;
}

/**
 * `null`: there is no default network (or its capabilities are gone). Otherwise: CAPTIVE_PORTAL is `captive`; VALIDATED (the platform's
 * own probe reached the internet) is `validated`; a network that is up but not validated (no probe result yet, partial connectivity,
 * no INTERNET capability) is `limited`. `metered` is the inverse of NOT_METERED.
 */
export function statusOf(caps: Capabilities | null): Contract.NetworkStatus {
  if (caps === null) return { internet: "none", metered: null };
  const internet = caps.captive ? "captive" : caps.validated && caps.internet ? "validated" : "limited";
  return { internet, metered: !caps.notMetered };
}
