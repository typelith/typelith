export { SESSION, SYSTEM, busError } from "@typelith/bindgen-dbus/errors";
import { DBusTransport } from "@typelith/bindgen-dbus";
import { DBUS_MEMBERS } from "../gen/linux.dbus.gen.js";
import { installTransport } from "../gen/linux.gen.js";

export const transport = new DBusTransport({ "browser:Request.dbusClose": { ...DBUS_MEMBERS["browser:Request.dbusClose"]!, noReply: true } }, DBUS_MEMBERS);
installTransport(transport);
