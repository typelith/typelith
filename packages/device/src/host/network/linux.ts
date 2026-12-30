// Linux: NetworkManager on the system bus (org.freedesktop.NetworkManager). The proxies come from
// ../../gen/linux.gen.ts (`lith bindgen dbus` of bindgen/linux/org.freedesktop.NetworkManager.xml) and run through
// @typelith/bindgen-dbus. Read-only: no probe is sent; "validated" only when NetworkManager's own connectivity check is on.
import type * as Contract from "../../network/contract.ts";
import { NetworkManager, Properties, type DBusValue } from "../../gen/linux.gen.js";
import { latest } from "@lapisui/capability-types/feed";
import { SYSTEM, busError } from "../linux-dbus.js";
import { internetOf, meteredOf } from "./linux-map.js";
import { others } from "./others.js";

const NM = "org.freedesktop.NetworkManager";
const PATH = "/org/freedesktop/NetworkManager";
/** The properties a snapshot reads: a PropertiesChanged naming any of them triggers a new snapshot. */
const WATCHED: readonly string[] = ["Connectivity", "Metered", "ConnectivityCheckAvailable", "ConnectivityCheckEnabled"];

function manager(): NetworkManager {
  return NetworkManager.proxy(SYSTEM, NM, PATH);
}

async function snapshot(nm: NetworkManager): Promise<Contract.NetworkStatus> {
  try {
    const [state, metered, available, enabled] = await Promise.all([
      nm.getConnectivity(), nm.getMetered(), nm.getConnectivityCheckAvailable(), nm.getConnectivityCheckEnabled(),
    ]);
    return { internet: internetOf(state, available && enabled), metered: meteredOf(metered) };
  } catch (error) {
    throw busError(error);
  }
}

export async function networkStatus() {
  return snapshot(manager());
}
networkStatus satisfies typeof Contract.networkStatus;

/** Emits what `read` gives, now and whenever one of `watched` has changed. */
async function follow<T>(watched: readonly string[], read: (nm: NetworkManager) => Promise<T>, emit: (value: T) => void, signal: AbortSignal): Promise<void> {
  const nm = manager();
  const props = Properties.proxy(SYSTEM, NM, PATH);
  // Subscribe before the first read so a change in between is not lost.
  let match: { close(): Promise<void> };
  try {
    match = await props.onPropertiesChanged(async (iface: string, changed: ReadonlyMap<string, DBusValue>, invalidated: ReadonlyArray<string>) => {
      if (iface !== NM || signal.aborted) return;
      if (!watched.some(name => changed.has(name) || invalidated.includes(name))) return;
      emit(await read(nm));
    });
  } catch (error) {
    throw busError(error);
  }
  try {
    emit(await read(nm));
    if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
  } finally {
    await match.close();
  }
}

export function watchNetwork() { return latest<Contract.NetworkStatus>((emit, signal) => follow(WATCHED, snapshot, emit, signal)); }
watchNetwork satisfies typeof Contract.watchNetwork;

/** Every activation has an object path of its own; "/" stands for none. */
async function primary(nm: NetworkManager): Promise<string | null> {
  try {
    const path = await nm.getPrimaryConnection();
    return path === "/" ? null : path;
  } catch (error) {
    throw busError(error);
  }
}
export function watchDefaultNetwork() { return latest<string | null>((emit, signal) => follow(["PrimaryConnection"], primary, others(emit), signal)); }
watchDefaultNetwork satisfies typeof Contract.watchDefaultNetwork;
