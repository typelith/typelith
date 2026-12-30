// The D-Bus Transport end-to-end program (e2e.test.mjs builds it with lith build and runs it against a private
// dbus-daemon as its session bus, with crates/lith-dbus examples/fake_portal.rs owning org.freedesktop.portal.Desktop).
// The modules under gen/ are `lith bindgen dbus` output of tests/bindgen/dbus/{org.freedesktop.DBus,xdg-portal}.xml.
import { DBusTransport, fds } from "@typelith/bindgen-dbus";
import { BusBatch, DBus, PlatformError, installTransport as installBus } from "./gen/bus.gen.js";
import { DBUS_MEMBERS as BUS_MEMBERS } from "./gen/bus.dbus.gen.js";
import { FileChooser, Request, installTransport as installPortal, type DBusValue } from "./gen/portal.gen.js";
import { DBUS_MEMBERS as PORTAL_MEMBERS } from "./gen/portal.dbus.gen.js";

function show(v: DBusValue | undefined): string {
  if (v === undefined) return "-";
  switch (v.kind) {
    case "string": return v.value;
    case "uint32": return String(v.value);
    case "bool": return String(v.value);
    case "array": return "[" + v.items.map(show).join(",") + "]";
    case "variant": return "<" + show(v.value) + ">";
    default: return v.kind;
  }
}

async function main(): Promise<void> {
  const transport = new DBusTransport(BUS_MEMBERS, PORTAL_MEMBERS);
  installBus(transport);
  installPortal(transport);
  const session = { kind: "session" } as const;
  const bus = DBus.proxy(session, "org.freedesktop.DBus", "/org/freedesktop/DBus");
  const me = transport.uniqueName(session);
  console.log("unique name", me.startsWith(":"));

  // methods
  const names = await bus.listNames();
  console.log("ListNames has me", names.includes(me), "has the portal", names.includes("org.freedesktop.portal.Desktop"));
  const id = await bus.getId();
  console.log("GetId", id.length, /^[0-9a-f]+$/.test(id));
  console.log("Features is a list", Array.isArray(await bus.getFeatures()));
  try {
    await bus.getNameOwner("org.example.Nobody");
    console.log("GetNameOwner answered");
  } catch (e) {
    console.log("GetNameOwner", e instanceof PlatformError ? e.code : "?", e instanceof Error && e.message.startsWith("org.freedesktop.DBus.Error.NameHasNoOwner: "));
  }

  // a signal: NameOwnerChanged for a name this program takes
  let changed: (line: string) => void = () => {};
  const owner = new Promise<string>((resolve) => { changed = resolve; });
  const watch = await bus.onNameOwnerChanged((name: string, old: string, now: string): void => {
    if (name === "org.lith.E2E") changed(`${name} old="${old}" new=me:${now === me}`);
  });
  console.log("RequestName", await bus.requestName("org.lith.E2E", 4));
  console.log("NameOwnerChanged", await owner);
  await watch.close();

  // one execBatch program
  const batch = new BusBatch();
  const sameId = batch.DBus_getId(bus);
  const has = batch.DBus_nameHasOwner(bus, "org.lith.E2E");
  await batch.run();
  console.log("batch", sameId.get() === id, has.get());

  // a service that takes a call and never answers: only a time limit ends the wait
  const hung = transport.exportObjects(session, { call: () => new Promise<Uint8Array>(() => {}) });
  hung.register("/hang", "interface org.freedesktop.DBus\nmethod GetId - s");
  transport.callTimeoutMs = 200;
  try {
    await DBus.proxy(session, me, "/hang").getId();
  } catch (e) {
    console.log("unanswered", e instanceof Error && e.message.startsWith("org.freedesktop.DBus.Error.NoReply"));
  }
  transport.callTimeoutMs = undefined;
  hung.close();

  // closing a handle ends the read waiting on it
  const pipe = fds.pipe();
  const reading = fds.read(pipe.read).then(() => "answered", () => "stopped");
  await new Promise<void>((resolve) => setTimeout(resolve, 50));
  fds.close(pipe.read);
  console.log("read", await reading);
  fds.close(pipe.write);

  // the portal request shape: subscribe to the predicted Request path, OpenFile with handle_token, Response arrives
  const token = "lith_e2e";
  const predicted = "/org/freedesktop/portal/desktop/request/" + me.slice(1).split(".").join("_") + "/" + token;
  let respond: (line: string) => void = () => {};
  const response = new Promise<string>((resolve) => { respond = resolve; });
  const request = Request.proxy(session, "org.freedesktop.portal.Desktop", predicted);
  const sub = await request.onResponse((code: number, results: ReadonlyMap<string, DBusValue>): void => {
    respond(`${code} uris=${show(results.get("uris"))} title=${show(results.get("title"))}`);
  });
  const chooser = FileChooser.proxy(session, "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop");
  const options = new Map<string, DBusValue>([["handle_token", { kind: "string", value: token }], ["multiple", { kind: "bool", value: false }]]);
  const handle = await chooser.openFile("", "Pick a file", options);
  console.log("OpenFile request path", handle === predicted);
  console.log("Response", await response);
  await sub.close();

  // the bus goes away and comes back (the test restarts it): the same proxy and its subscription work again
  let again: (line: string) => void = () => {};
  const resumed = new Promise<string>((resolve) => { again = resolve; });
  const kept = await bus.onNameOwnerChanged((name: string, _old: string, now: string): void => {
    if (name === "org.lith.Again") again(`${name} ${now === transport.uniqueName(session)}`);
  });
  const up = async (): Promise<boolean> => { try { await bus.getId(); return true; } catch { return false; } };
  const until = async (state: boolean): Promise<void> => {
    for (let i = 0; await up() !== state; i++) {
      if (i === 200) throw new Error(`the bus never became ${state ? "reachable" : "unreachable"}`);
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
  };
  console.log("stop the bus");
  await until(false);
  console.log("start the bus");
  await until(true);
  console.log("RequestName", await bus.requestName("org.lith.Again", 4));
  console.log("NameOwnerChanged", await resumed);
  await kept.close();
  await transport.close();
  console.log("done");
}

await main();
