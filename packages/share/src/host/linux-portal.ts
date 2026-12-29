import { createPortalRequest } from "@typelith/dbus/portal";
import { Request } from "../gen/linux.gen.js";
import { transport } from "./linux-dbus.js";
export { PORTAL, PORTAL_PATH, responseError } from "@typelith/dbus/portal";

export const portalRequest = createPortalRequest(transport, (bus, name, path) => Request.proxy(bus, name, path));
