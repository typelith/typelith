// Linux: GeoClue2 on the system bus (org.freedesktop.GeoClue2). The proxies come from ../gen/linux.gen.ts
// (`lith bindgen dbus` of bindgen/linux/org.freedesktop.GeoClue2.xml) and run through @typelith/bindgen-dbus.
//
// GeoClue has no "may this app locate" query: a Client is authorised when Start() is accepted (its configuration's app list or
// the user's agent decides, AccessDenied otherwise), and there is no prompt call on the bus. So getPermission() probes with a real
// client (CreateClient, DesktopId, Start, Stop), requestForeground() is the same probe again (the system's own agent shows any
// prompt on Start; nothing here can show one), and the accuracy is what the service says it can give (AvailableAccuracyLevel:
// EXACT = full; anything below = reduced; NONE = location services are off: `restricted`).
// DesktopId is the executable's base name (GeoClue matches it against its app list and the .desktop files).
// highAccuracy requests EXACT (8); otherwise NEIGHBORHOOD (5): GeoClue caps both at what the user's setting allows.
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed, type PlatformErrorCode } from "@lapisui/capability-types";
import { DBusTransport, dbusErrorName, dbusServiceAbsent, platformCode } from "@typelith/bindgen-dbus";
import { programName } from "@typelith/bindgen-dbus/service";
import { DBUS_MEMBERS } from "../gen/linux.dbus.gen.js";
import { Client, Location, Manager, installTransport } from "../gen/linux.gen.js";
import { latest } from "@lapisui/capability-types/feed";

const NAME = "org.freedesktop.GeoClue2";
const MANAGER = "/org/freedesktop/GeoClue2/Manager";
const BUS = { kind: "system" } as const;
const NO_LOCATION = "/";
const EXACT = 8;
const NEIGHBORHOOD = 5;
const DEFAULT_TIMEOUT_MS = 30000;
/** An agent registers when it sees the service on the bus; one that needs longer than this is not there. */
const AGENT_WAIT_MS = 5000;
/** Its first call starts the service, which says NONE until it has looked at its sources (some 100 ms). */
const SETTLE_MS = 1000;

const transport = new DBusTransport(DBUS_MEMBERS);
installTransport(transport);

function fail(error: unknown): PlatformError {
  if (error instanceof PlatformError && error.code !== "INTERNAL") return error;
  if (dbusServiceAbsent(error)) return new PlatformError("UNSUPPORTED_OS", error);
  if (dbusErrorName(error) === "org.freedesktop.DBus.Error.AccessDenied") return new PlatformError("PERMISSION_DENIED", error);
  const code = platformCode(error);
  return new PlatformError(code === null ? "INTERNAL" : code as PlatformErrorCode, error);
}

async function availableLevel(manager: Manager): Promise<number> {
  for (const end = Date.now() + SETTLE_MS; ; await new Promise<void>(resolve => { setTimeout(resolve, 50); })) {
    const level = await manager.getAvailableAccuracyLevel();
    if (level !== 0 || Date.now() >= end) return level;
  }
}

/**
 * GeoClue answers CreateClient when the user's agent (gnome-shell, geoclue-demo-agent) has registered: on a desktop without
 * one it never answers. Nobody is there to allow this program, which is what a denial is. Only this call is limited: Start
 * may be waiting for the user.
 */
async function createClient(manager: Manager): Promise<string> {
  transport.callTimeoutMs = AGENT_WAIT_MS;
  const created = manager.createClient(); // the limit is read when the call is made
  transport.callTimeoutMs = undefined;
  try {
    return await created;
  } catch (error) {
    if (dbusErrorName(error) === "org.freedesktop.DBus.Error.NoReply") throw new PlatformError("PERMISSION_DENIED", "GeoClue has no agent for this user that could allow it");
    throw error;
  }
}

function accuracyOf(level: number): Contract.LocationPermission["accuracy"] {
  return level >= EXACT ? "full" : "reduced";
}

/** A GeoClue client of this program; `close` stops it and asks the manager to delete it. */
class Session {
  readonly client: Client;
  readonly level: number;
  private readonly manager: Manager;
  private readonly path: string;
  private started = false;
  private constructor(manager: Manager, path: string, level: number) {
    this.manager = manager;
    this.path = path;
    this.level = level;
    this.client = Client.proxy(BUS, NAME, path);
  }
  static async open(options: Contract.LocationOptions | undefined): Promise<Session> {
    const manager = Manager.proxy(BUS, NAME, MANAGER);
    let session: Session;
    try {
      const level = await availableLevel(manager);
      // NONE: the user switched location services off (or no source exists): no client could ever get a position
      if (level === 0) throw new PlatformError("PERMISSION_RESTRICTED", "GeoClue reports no available accuracy level (location services are off)");
      // CreateClient, not GetClient: that one hands the same client to everyone in the program, and closing ours would stop a watch.
      session = new Session(manager, await createClient(manager), level);
    } catch (error) {
      await manager.close();
      throw error;
    }
    try {
      await session.client.setDesktopId(programName());
      await session.client.setRequestedAccuracyLevel(options?.highAccuracy === true ? EXACT : NEIGHBORHOOD);
    } catch (error) {
      await session.close();
      throw error;
    }
    return session;
  }
  async start(): Promise<void> {
    await this.client.start();
    this.started = true;
  }
  async close(): Promise<void> {
    if (this.started) await this.client.stop().catch(() => undefined);
    await this.manager.deleteClient(this.path).catch(() => undefined);
    await this.client.close();
    await this.manager.close();
  }
}

async function positionAt(path: string): Promise<Contract.GeoPosition> {
  await using where = Location.proxy(BUS, NAME, path);
  const [latitude, longitude, accuracyMeters, stamp] = await Promise.all([where.getLatitude(), where.getLongitude(), where.getAccuracy(), where.getTimestamp()]);
  return { latitude, longitude, accuracyMeters, epochMs: Number(stamp.f0) * 1000 + Math.floor(Number(stamp.f1) / 1000) };
}

async function probe(): Promise<Contract.LocationPermission> {
  try {
    const session = await Session.open(undefined);
    try {
      await session.start();
      return { state: "granted", scope: "foreground", accuracy: accuracyOf(session.level) };
    } finally {
      await session.close();
    }
  } catch (error) {
    const e = fail(error);
    if (e.code === "PERMISSION_DENIED") return { state: "denied", scope: "none", accuracy: "reduced" };
    if (e.code === "PERMISSION_RESTRICTED") return { state: "restricted", scope: "none", accuracy: "reduced" };
    throw e;
  }
}

export const getPermission: typeof Contract.getPermission = probe;

export const requestForeground: typeof Contract.requestForeground = probe;

export const current: typeof Contract.current = async (options) => {
  try {
    const session = await Session.open(options);
    let match: { close(): Promise<void> } | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      let arrived: (path: string) => void = () => {};
      const first = new Promise<string>(resolve => { arrived = resolve; });
      match = await session.client.onLocationUpdated((_old, next) => { arrived(next); });
      await session.start();
      const known = await session.client.getLocation();
      const path = known !== NO_LOCATION ? known : await Promise.race([first, new Promise<string>((_, reject) => {
        timer = setTimeout(() => reject(new PlatformError("HARDWARE_UNAVAILABLE", "GeoClue gave no position in time")), options?.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      })]);
      return await positionAt(path);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      try { await match?.close(); } finally { await session.close(); }
    }
  } catch (error) {
    throw fail(error);
  }
};

export const watch: typeof Contract.watch = async (options) => {
  // fail now (service absent, denied, off), not in the first next()
  let opened: Session;
  try {
    opened = await Session.open(options);
    try {
      await opened.start();
    } catch (error) {
      await opened.close();
      throw error;
    }
  } catch (error) {
    throw fail(error);
  }
  const feed: Feed<Contract.GeoPosition> = latest<Contract.GeoPosition>(async (emit, signal) => {
    let match: { close(): Promise<void> } | undefined;
    try {
      match = await opened.client.onLocationUpdated(async (_old, next) => {
        if (!signal.aborted) emit(await positionAt(next));
      });
      const known = await opened.client.getLocation();
      if (known !== NO_LOCATION && !signal.aborted) emit(await positionAt(known));
      if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    } finally {
      try { await match?.close(); } finally { await opened.close(); }
    }
  });
  return feed;
};
