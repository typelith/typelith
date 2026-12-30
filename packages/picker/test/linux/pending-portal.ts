import { DBusTransport, Out, SESSION, type DBusExport } from "@typelith/bindgen-dbus";
import { $read_DBusValue } from "@typelith/bindgen-dbus/codec";
import { Reader, readMap, readStr } from "@typelith/bindgen-runtime/bincode-le";
import { PORTAL, PORTAL_PATH } from "@typelith/bindgen-dbus/portal";
import { DBus, installTransport } from "../../../app/src/gen/linux.gen.js";
import { DBUS_MEMBERS } from "../../../app/src/gen/linux.dbus.gen.js";

const transport = new DBusTransport(DBUS_MEMBERS);
installTransport(transport);
const release = Promise.withResolvers<void>();
const closes: string[] = [];
const request = "org.freedesktop.portal.Request";
let path = "";
const objects: DBusExport = transport.exportObjects(SESSION, {
  async call(call): Promise<Uint8Array> {
    const out = new Out();
    if (call.member === "Close") {
      closes.push(call.path);
      return new Promise<Uint8Array>(() => {});
    }
    if (call.member === "Closes") out.str(closes.join(","));
    else if (call.member === "Release") release.resolve();
    else if (call.member === "Answer") {
      out.u32(1);
      out.u64(0n);
      objects.emit(path, request, "Response", "ua{sv}", out.finish());
      return new Uint8Array();
    } else {
      if (call.args.str() !== "" || path !== "") throw new Error("unexpected parent or second request");
      call.args.str();
      const options = readMap(new Reader(call.args.rest()), 13, readStr, $read_DBusValue);
      const token = options.get("handle_token");
      if (token === undefined || token.kind !== "string") throw new Error("missing handle_token");
      const predicted = PORTAL_PATH + "/request/" + call.sender.slice(1).replaceAll(".", "_") + "/" + token.value;
      path = call.member === "SaveFile" ? predicted + "_legacy" : predicted;
      const declaration = "interface " + request + "\nmethod Close - -\nsignal Response ua{sv}\n";
      objects.register(predicted, declaration);
      if (path !== predicted) objects.register(path, declaration);
      console.log(call.member, path);
      if (call.member === "SaveFile") await release.promise;
      out.str(path);
    }
    return out.finish();
  },
});
objects.register(PORTAL_PATH, "interface org.freedesktop.portal.FileChooser\nmethod OpenFile ssa{sv} o\nmethod SaveFile ssa{sv} o\n");
objects.register("/test", "interface org.lapis.Test\nmethod Closes - s\nmethod Release - -\nmethod Answer - -\n");
const bus = DBus.proxy(SESSION, "org.freedesktop.DBus", "/org/freedesktop/DBus");
if (await bus.requestName(PORTAL, 4) !== 1) throw new Error("portal name taken");
console.log("ready");
