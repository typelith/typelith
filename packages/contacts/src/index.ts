import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { ContactSummary, PhoneSelection, EmailSelection } from "./contract.d.ts";
export { PlatformError } from "@lapisui/capability-types";
export const pickContact: typeof Contract.pickContact = host.pickContact;
export const pickPhone: typeof Contract.pickPhone = host.pickPhone;
export const pickEmail: typeof Contract.pickEmail = host.pickEmail;
