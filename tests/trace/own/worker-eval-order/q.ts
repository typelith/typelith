import { P_TAG } from "./p.js";
import { log } from "./log.js";

log.push("q:" + P_TAG);

export class Q {
  static origin: string = "q<" + P_TAG + ">";
  m(): string { return "m" + P_TAG; }
}
