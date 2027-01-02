import type * as Contract from "./contract.d.ts";
import * as host from "#host/dialog";

export { PlatformError } from "@lapisui/capability-types";
export const alert: typeof Contract.alert = host.alert;
export const confirm: typeof Contract.confirm = host.confirm;
