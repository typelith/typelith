import type { DirentBatch } from "lith:internal:system";
import { Dirent } from "../lith/fs.js";
import { __utf8Decode } from "../text/text-encoding.js";

export function* decodeDirents(batch: DirentBatch, path: string): Generator<Dirent> {
  const kinds = new Uint8Array(batch.kinds);
  const offsets = new DataView(batch.nameOffsets);
  const names = new Uint8Array(batch.nameBytes);
  if (offsets.byteLength !== (kinds.length + 1) * 4 || offsets.getUint32(0, true) !== 0 ||
      offsets.getUint32(kinds.length * 4, true) !== names.length) throw new RangeError("Invalid directory columns");
  let start = 0;
  for (let i = 0; i < kinds.length; i++) {
    const end = offsets.getUint32((i + 1) * 4, true);
    const kind = kinds[i]!;
    if (start > end || end > names.length || kind > 3) throw new RangeError("Invalid directory entry");
    yield new Dirent(__utf8Decode(names.subarray(start, end), true), path, kind === 1, kind === 2, kind === 3);
    start = end;
  }
}
