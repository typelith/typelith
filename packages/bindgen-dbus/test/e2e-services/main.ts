// End to end (e2e-services.test.mjs builds it with lith build and runs it against a private dbus-daemon with the REAL
// xdg-desktop-portal and gnome-keyring on it): unix fds through the real daemon and the real Trash portal, a program that
// exports an object and is called through a generated proxy, and Secret Service sessions of both algorithms.
// gen/infra.* are `lith bindgen dbus --export-decls` output of tests/bindgen/dbus/services.xml.
import { DBusError, DBusTransport, Out, fds, type Bus } from "@typelith/bindgen-dbus";
import * as process from "lith:process";
import { DBus, installTransport as installBus } from "./gen/bus.gen.js";
import { DBUS_MEMBERS as BUS_MEMBERS } from "./gen/bus.dbus.gen.js";
import { Collection, Item, Player, Trash, installTransport as installInfra, type DBusValue } from "./gen/infra.gen.js";
import { DBUS_MEMBERS as INFRA_MEMBERS } from "./gen/infra.dbus.gen.js";
import { DBUS_EXPORT_DECLS } from "./gen/infra.dbus-export.gen.js";

const text = new TextDecoder();
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const transport = new DBusTransport(BUS_MEMBERS, INFRA_MEMBERS);
  installBus(transport);
  installInfra(transport);
  const session: Bus = { kind: "session" };
  const address = process.env["DBUS_SESSION_BUS_ADDRESS"] ?? "";
  const other: Bus = { kind: "address", address };
  const dbus = DBus.proxy(session, "org.freedesktop.DBus", "/org/freedesktop/DBus");
  for (const name of ["org.freedesktop.portal.Desktop", "org.freedesktop.secrets"]) {
    let tries = 0;
    while (!(await dbus.nameHasOwner(name))) {
      if (++tries > 200) throw new Error(`${name} never appeared`);
      await sleep(100);
    }
  }
  console.log("services up");

  // 1. fds to the real portal: Trash.TrashFile takes an O_PATH descriptor and trashes the file it names
  const file = process.env["LITH_E2E_TRASH"] ?? "";
  fds.close(fds.open(file, true));
  const target = fds.open(file, false, true);
  const trash = Trash.proxy(session, "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop");
  console.log("TrashFile", await trash.trashFile(target));
  fds.close(target);
  let gone = false;
  try { fds.close(fds.open(file)); } catch { gone = true; }
  console.log("file is gone", gone);

  // 2. a program that is a service: exported through a connection, called through a generated proxy on another
  const exported = transport.exportObjects(session, {
    async call(c) {
      const out = new Out();
      switch (c.member) {
        case "Add": { const a = c.args.i32(); const b = c.args.i32(); c.args.end(); out.i32(a + b); return out.finish(); }
        case "Open": {
          c.args.str();
          const pipe = fds.pipe();
          await fds.write(pipe.write, new TextEncoder().encode("from the exported object"));
          fds.close(pipe.write);
          out.u32(pipe.read);
          return out.finish();
        }
        case "OpenSession": {
          out.u32(9); // a variant: the string ""
          out.str("");
          out.str("/session/1");
          return out.finish();
        }
        default: throw new DBusError("org.example.Error.Busy", "not now");
      }
    },
    setProperty(_p, _i, name, _s, value) { console.log("remote set", name, value.f64()); },
  });
  exported.register("/player", DBUS_EXPORT_DECLS["org.example.Player"]!);
  const one = new Out();
  one.f64(0.5);
  exported.setProperty("/player", "org.example.Player", "Volume", "d", one.finish());
  const title = new Out();
  title.str("Song");
  exported.setProperty("/player", "org.example.Player", "Title", "s", title.finish());

  const me = transport.uniqueName(session);
  const player = Player.proxy(other, me, "/player");
  console.log("Add", await player.add(2, 40));
  const handle = await player.open("x");
  console.log("Open read", text.decode(await fds.read(handle)));
  fds.close(handle);
  try { await player.quit(); console.log("Quit answered"); } catch (e) { console.log("Quit", e instanceof Error ? e.message : "?"); }
  console.log("Volume", await player.getVolume(), "Title", await player.getTitle());
  let played: (s: string) => void = () => {};
  const track = new Promise<string>((r) => { played = r; });
  const sub = await player.onPlayed((t: string): void => { played(t); });
  await player.setVolume(0.9);
  console.log("Volume now", await player.getVolume());
  const body = new Out();
  body.str("Next");
  exported.emit("/player", "org.example.Player", "Played", "s", body.finish());
  console.log("Played", await track);
  await sub.close();
  // this thread answers the OpenSession it is waiting for: opening a session must not hold it up
  exported.register("/org/freedesktop/secrets", "interface org.freedesktop.Secret.Service\nmethod OpenSession sv vo");
  const own = await transport.openSecretSession(other, "plain", me);
  console.log("own session", own.path);
  own.close(); // nobody answers this Close
  exported.close();

  // 3. Secret Service: both algorithms against gnome-keyring, a secret stored through one and read through the other
  const collection = Collection.proxy(session, "org.freedesktop.secrets", "/org/freedesktop/secrets/collection/session");
  const dh = await transport.openSecretSession(session);
  const plain = await transport.openSecretSession(session, "plain");
  console.log("sessions", dh.algorithm, plain.algorithm, dh.path !== plain.path);
  const secret = new TextEncoder().encode("hunter2");
  const sealed = dh.encrypt(secret);
  const props = new Map<string, DBusValue>([
    ["org.freedesktop.Secret.Item.Label", { kind: "string", value: "lith e2e" }],
    ["org.freedesktop.Secret.Item.Attributes", { kind: "dict", keySignature: "s", valueSignature: "s", entries: [{ key: { kind: "string", value: "lith" }, value: { kind: "string", value: "e2e" } }] }],
  ]);
  const made = await collection.createItem(props, { f0: dh.path, f1: sealed.parameters, f2: sealed.value, f3: "text/plain" }, true);
  const item = Item.proxy(session, "org.freedesktop.secrets", made.item);
  const viaDh = await item.getSecret(dh.path);
  console.log("dh read", text.decode(dh.decrypt(viaDh.f1, viaDh.f2)), "ciphertext differs", text.decode(viaDh.f2) !== "hunter2");
  const viaPlain = await item.getSecret(plain.path);
  console.log("plain read", text.decode(plain.decrypt(viaPlain.f1, viaPlain.f2)), "no parameters", viaPlain.f1.length === 0);
  let refused = false;
  try { dh.decrypt(new Uint8Array(8), viaDh.f2); } catch { refused = true; }
  console.log("short IV refused", refused);
  dh.close();
  plain.close();

  await transport.close();
  console.log("done");
}

await main();
