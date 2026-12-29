// AUTO-GENERATED from tools/wire/sab-schemas.ts (Presented, lith::sab). DO NOT EDIT.
// Regenerate: node tools/gen.mjs --only sab

import { SabSeqlockReader } from "../../sab-wire.gen.js";

export const PRESENTED_VERSION = 0x0001df7b;
export const PRESENTED_PAGE_ROWS = 4096;

export interface PresentedControl {
  sceneSequenceLow: number;
  sceneSequenceHigh: number;
}

export interface PresentedNodes {
  id: number;
  flags: number;
  x: number;
  y: number;
  width: number;
  height: number;
  scaleX: number;
  scaleY: number;
  opacity: number;
  scrollX: number;
  scrollY: number;
  reserved: number;
}

export interface PresentedValues {
  valueId: number;
  flags: number;
  sequence: number;
  reserved: number;
  value: number;
  velocity: number;
}

/** Reads rows of the Presented pages Rust publishes (lith::sab pages). */
export class PresentedReader {
  readonly #seqlock: SabSeqlockReader;
  constructor(control: SharedArrayBuffer) {
    this.#seqlock = new SabSeqlockReader(control, 0, 4, PRESENTED_VERSION, "Presented");
  }
  /** Row `slot` (within its page) of nodes; false when all 8 attempts overlapped a write. */
  readNodes(page: Uint32Array, slot: number, row: PresentedNodes, control: PresentedControl): boolean {
    const base = slot * 12;
    return this.#seqlock.read((c, version) => {
      const id = this.#seqlock.loadU32(page, base + 0);
      const flags = this.#seqlock.loadU32(page, base + 1);
      const x = this.#seqlock.loadF32(page, base + 2);
      const y = this.#seqlock.loadF32(page, base + 3);
      const width = this.#seqlock.loadF32(page, base + 4);
      const height = this.#seqlock.loadF32(page, base + 5);
      const scaleX = this.#seqlock.loadF32(page, base + 6);
      const scaleY = this.#seqlock.loadF32(page, base + 7);
      const opacity = this.#seqlock.loadF32(page, base + 8);
      const scrollX = this.#seqlock.loadF32(page, base + 9);
      const scrollY = this.#seqlock.loadF32(page, base + 10);
      const reserved = this.#seqlock.loadU32(page, base + 11);
      const sceneSequenceLow = this.#seqlock.loadU32(c, 2);
      const sceneSequenceHigh = this.#seqlock.loadU32(c, 3);
      if (!this.#seqlock.stable(version)) return false;
      row.id = id;
      row.flags = flags;
      row.x = x;
      row.y = y;
      row.width = width;
      row.height = height;
      row.scaleX = scaleX;
      row.scaleY = scaleY;
      row.opacity = opacity;
      row.scrollX = scrollX;
      row.scrollY = scrollY;
      row.reserved = reserved;
      control.sceneSequenceLow = sceneSequenceLow;
      control.sceneSequenceHigh = sceneSequenceHigh;
      return true;
    });
  }
  /** Row `slot` (within its page) of values; false when all 8 attempts overlapped a write. */
  readValues(page: Uint32Array, slot: number, row: PresentedValues, control: PresentedControl): boolean {
    const base = slot * 8;
    return this.#seqlock.read((c, version) => {
      const valueId = this.#seqlock.loadU32(page, base + 0);
      const flags = this.#seqlock.loadU32(page, base + 1);
      const sequence = this.#seqlock.loadU32(page, base + 2);
      const reserved = this.#seqlock.loadU32(page, base + 3);
      const value = this.#seqlock.loadF64(page, base + 4);
      const velocity = this.#seqlock.loadF64(page, base + 6);
      const sceneSequenceLow = this.#seqlock.loadU32(c, 2);
      const sceneSequenceHigh = this.#seqlock.loadU32(c, 3);
      if (!this.#seqlock.stable(version)) return false;
      row.valueId = valueId;
      row.flags = flags;
      row.sequence = sequence;
      row.reserved = reserved;
      row.value = value;
      row.velocity = velocity;
      control.sceneSequenceLow = sceneSequenceLow;
      control.sceneSequenceHigh = sceneSequenceHigh;
      return true;
    });
  }
}
