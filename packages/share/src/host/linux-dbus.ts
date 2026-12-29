export { SESSION, SYSTEM, busError } from "@typelith/dbus/errors";
import { DBusTransport } from "@typelith/dbus";
import { DBUS_MEMBERS } from "../gen/linux.dbus.gen.js";
import { installTransport } from "../gen/linux.gen.js";

export const transport = new DBusTransport({ "share:Request.dbusClose": { ...DBUS_MEMBERS["share:Request.dbusClose"]!, noReply: true } }, DBUS_MEMBERS);
installTransport(transport);
