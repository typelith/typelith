// Linux: NetworkManager on the system bus (org.freedesktop.NetworkManager). The classes come from
// ../../gen/linux.gen.ts (`lith bindgen dbus` of bindgen/linux/org.freedesktop.NetworkManager.xml).
// Read-only: no probe is sent; "validated" only when NetworkManager's own connectivity check is on.
import type * as Contract from "../../network/contract.ts";
import { latest } from "@lapisui/capability-types/feed";
import { busError } from "@typelith/bindgen-dbus/errors";
import { systemBus } from "@typelith/bindgen-dbus/bus";
import { NetworkManager, Properties } from "../../gen/linux.gen.js";
import { internetOf, meteredOf } from "./linux-map.js";
import { others } from "./others.js";

const NM = "org.freedesktop.NetworkManager";
const PATH = "/org/freedesktop/NetworkManager";
/** The properties a snapshot reads: a PropertiesChanged naming any of them triggers a new snapshot. */
const WATCHED: readonly string[] = ["Connectivity", "Metered", "ConnectivityCheckAvailable", "ConnectivityCheckEnabled"];

async function snapshot(nm: NetworkManager): Promise<Contract.NetworkStatus> {
  const [state, metered, available, enabled] = await Promise.all([
    nm.getConnectivity(), nm.getMetered(), nm.getConnectivityCheckAvailable(), nm.getConnectivityCheckEnabled(),
  ]);
  return { internet: internetOf(state, available && enabled), metered: meteredOf(metered) };
}

export async function status() {
  try {
    return await snapshot(new NetworkManager(await systemBus(), NM, PATH));
  } catch (error) {
    throw busError(error);
  }
}
status satisfies typeof Contract.status;

/** Emits what `read` gives, now and whenever one of `watched` has changed. */
async function follow<T>(watched: readonly string[], read: (nm: NetworkManager) => Promise<T>, emit: (value: T) => void, signal: AbortSignal): Promise<void> {
  try {
    const bus = await systemBus();
    const nm = new NetworkManager(bus, NM, PATH);
    // Subscribe before the first read so a change in between is not lost.
    using changes = new Properties(bus, NM, PATH).onPropertiesChanged({ signal });
    emit(await read(nm));
    for await (const [iface, changed, invalidated] of changes) {
      if (iface !== NM || signal.aborted) continue;
      if (!watched.some(name => changed.has(name) || invalidated.includes(name))) continue;
      emit(await read(nm));
    }
  } catch (error) {
    throw busError(error);
  }
}

export function watch(opts?: { signal?: AbortSignal }) { return latest<Contract.NetworkStatus>((emit, signal) => follow(WATCHED, snapshot, emit, signal), opts?.signal); }
watch satisfies typeof Contract.watch;

/** Every activation has an object path of its own; "/" stands for none. */
async function primary(nm: NetworkManager): Promise<string | null> {
  const path = await nm.getPrimaryConnection();
  return path === "/" ? null : path;
}
export function watchDefault(opts?: { signal?: AbortSignal }) { return latest<string | null>((emit, signal) => follow(["PrimaryConnection"], primary, others(emit), signal), opts?.signal); }
watchDefault satisfies typeof Contract.watchDefault;
