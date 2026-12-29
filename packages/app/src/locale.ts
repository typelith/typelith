import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { Locale } from "./contract.d.ts";
export const locale: typeof Contract.locale = host.locale;
export const watchLocale: typeof Contract.watchLocale = host.watchLocale;
