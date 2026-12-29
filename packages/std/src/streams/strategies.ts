import { is, str, internalFields } from "lith:internal:core";
// CountQueuingStrategy / ByteLengthQueuingStrategy (WHATWG Streams §7.2, §7.3). The size functions
// are one shared function object each (per realm), named "size", that do not check `this`.

import { TypeError } from "../values/errors.js";
import { __toNumber } from "../values/core.js";
import { __isPrimitive } from "../values/core.js";

type __InitView = { highWaterMark: unknown };
type __ByteLengthView = { byteLength: unknown };

// the QueuingStrategyInit dictionary: `required unrestricted double highWaterMark`
function initHighWaterMark(init: unknown, who: string): number {
  if (is.undefined(init) || is.null(init) || __isPrimitive(init)) {
    throw new TypeError(str.concat(who, ": the init argument must be an object with a highWaterMark"));
  }
  const v = (init as __InitView).highWaterMark;
  if (is.undefined(v)) throw new TypeError(str.concat(who, ": highWaterMark is required"));
  return __toNumber(v);
}

const __countSize = { size: (): number => 1 }.size;
const __byteLengthSize = { size: (chunk?: unknown): unknown => (chunk as __ByteLengthView).byteLength }.size;

@internalFields
export class CountQueuingStrategy {
  __highWaterMark: number;
  constructor(init: unknown) {
    this.__highWaterMark = initHighWaterMark(init, "CountQueuingStrategy");
  }
  get highWaterMark(): number {
    return this.__highWaterMark;
  }
  get size(): (chunk?: unknown) => number {
    return __countSize;
  }
}

@internalFields
export class ByteLengthQueuingStrategy {
  __highWaterMark: number;
  constructor(init: unknown) {
    this.__highWaterMark = initHighWaterMark(init, "ByteLengthQueuingStrategy");
  }
  get highWaterMark(): number {
    return this.__highWaterMark;
  }
  get size(): (chunk?: unknown) => unknown {
    return __byteLengthSize;
  }
}

export {
  ByteLengthQueuingStrategy as __lib_ByteLengthQueuingStrategy,
  CountQueuingStrategy as __lib_CountQueuingStrategy,
};
