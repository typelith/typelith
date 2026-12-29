// Node's `maxOutputLength`, shared by lith:compress and DecompressionStream.
import { RangeError } from "../values/errors.js";

export function __maxOutputLength(max: number | undefined): number {
  if (max === undefined) return Number.MAX_SAFE_INTEGER;
  if (!(max >= 1 && max <= Number.MAX_SAFE_INTEGER)) {
    const error = new RangeError('The value of "options.maxOutputLength" is out of range. It must be >= 1 and <= ' + Number.MAX_SAFE_INTEGER + ". Received " + String(max));
    error.code = "ERR_OUT_OF_RANGE";
    throw error;
  }
  return max;
}
