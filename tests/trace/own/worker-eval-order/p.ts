import { Q } from "./wre.js";
import { log } from "./log.js";

log.push("p");
export const P_TAG = "p";

export function describe(): string {
  return Q.origin + ":" + new Q().m();
}
