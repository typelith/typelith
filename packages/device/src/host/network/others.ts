import type * as Contract from "../../network/contract.ts";

/** Passes a name on when it is not the one before. */
export function others(emit: (name: string | null) => void): (name: string | null) => void {
  let last: string | null | undefined;
  return name => {
    if (name === last) return;
    last = name;
    emit(name);
  };
}
/** Where the system has no name for a network: what is known of it. */
export function nameOf({ internet, metered }: Contract.NetworkStatus): string | null { return internet === "none" ? null : internet + " " + String(metered); }
