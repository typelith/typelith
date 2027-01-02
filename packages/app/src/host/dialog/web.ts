import type * as Contract from "../../contract.d.ts";
import { unsupported } from "@lapisui/capability-types";

export const alert: typeof Contract.alert = async message => {
  if (!globalThis.window?.alert) unsupported();
  window.alert(message);
};

export const confirm: typeof Contract.confirm = async message => {
  if (!globalThis.window?.confirm) unsupported();
  return window.confirm(message);
};
