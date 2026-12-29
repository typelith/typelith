// AUTO-GENERATED from tools/wire/sab-schemas.ts (SqlParameters, lith::sab). DO NOT EDIT.
// Regenerate: node tools/gen.mjs --only sab

import { writeSabPacket } from "../sab-wire.gen.js";
export { BytePool } from "../sab-wire.gen.js";

export const SQL_PARAMETERS_MAGIC = 0x31444e42;
export const SQL_PARAMETERS_VERSION = 0x0001eec5;

export interface SqlParametersSections {
  readonly valueTags: Uint8Array;
  readonly values: readonly Uint8Array[];
}

/** A new SharedArrayBuffer holding one SqlParameters packet left READY for the Rust reader. */
export function writeSqlParameters(input: SqlParametersSections): SharedArrayBuffer {
  return writeSabPacket("SqlParameters", SQL_PARAMETERS_MAGIC, SQL_PARAMETERS_VERSION, true, [], [
    { kind: "u8", data: input.valueTags },
    { kind: "pool", items: input.values },
  ]);
}
