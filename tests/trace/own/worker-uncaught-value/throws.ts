import { workerData } from "lith:worker";

class Missing extends Error {
  code = "E_MISSING";
  constructor(what: string) { super(what + " is missing"); this.name = "Missing"; }
}
switch (workerData) {
  case "syntax": JSON.parse("{"); break;
  case "class": throw new Missing("a file");
  case "cause": throw new Error("outer", { cause: new RangeError("inner") });
  case "text": throw "only a text";
  case "object": throw { reason: ["a", 1] };
  case "rejection": void Promise.reject(new TypeError("nobody waits")); break;
  case "timer": setTimeout(() => { throw new Error("later"); }, 1); break;
  case "undefined": throw undefined;
}
