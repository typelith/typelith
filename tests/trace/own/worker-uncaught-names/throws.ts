import { workerData } from "lith:worker";

type Names = { describe: unknown; valueOf: unknown; hasOwnProperty: unknown };
const error = new RangeError("text");
const names = error as unknown as Names;
switch (workerData) {
  case "object": names.valueOf = "a text"; names.hasOwnProperty = "a text"; break;
  case "other class": names.describe = "a text"; break;
}
throw error;
