// AUTO-GENERATED from tools/wire/sab-schemas.ts (EditEvents, lith::sab). DO NOT EDIT.
// Regenerate: node tools/gen.mjs --only sab

import { BytePool, openSabPacket, type SabSectionSpec } from "../../sab-wire.gen.js";
export { BytePool };

export const EDIT_EVENTS_MAGIC = 0x4544454c;
export const EDIT_EVENTS_VERSION = 0x0001e5cb;
export const EDIT_EVENTS_HEADER_BYTES = 144;
export const EDIT_EVENTS_BATCHES_ROW_BYTES = 64;
export const EDIT_EVENTS_ACKNOWLEDGMENTS_ROW_BYTES = 24;
export const EDIT_EVENTS_MUTATIONS_ROW_BYTES = 64;
export const EDIT_EVENTS_INTENTS_ROW_BYTES = 48;
export const EDIT_EVENTS_TRANSFERS_ROW_BYTES = 8;

/** 16-word rows, read in place (lith::sab rows section). */
export class BatchesSection {
  readonly length: number;
  readonly #words: Uint32Array;
  readonly #numbers: Float64Array;
  constructor(buffer: ArrayBufferLike, at: number, count: number) {
    this.length = count;
    this.#words = new Uint32Array(buffer, at, count * 16);
    this.#numbers = new Float64Array(buffer, at, count * 8);
  }
  sid(i: number): number { return this.#numbers[i * 8 + 0]!; }
  fromRev(i: number): number { return this.#numbers[i * 8 + 1]!; }
  toRev(i: number): number { return this.#numbers[i * 8 + 2]!; }
  anchor(i: number): number { return this.#numbers[i * 8 + 3]!; }
  head(i: number): number { return this.#numbers[i * 8 + 4]!; }
  composing(i: number): number { return this.#numbers[i * 8 + 5]!; }
  start(i: number): number { return this.#words[i * 16 + 12]!; }
  end(i: number): number { return this.#words[i * 16 + 13]!; }
  markedStart(i: number): number { return this.#words[i * 16 + 14]!; }
  markedEnd(i: number): number { return this.#words[i * 16 + 15]!; }
}

/** 6-word rows, read in place (lith::sab rows section). */
export class AcknowledgmentsSection {
  readonly length: number;
  readonly #words: Uint32Array;
  readonly #numbers: Float64Array;
  constructor(buffer: ArrayBufferLike, at: number, count: number) {
    this.length = count;
    this.#words = new Uint32Array(buffer, at, count * 6);
    this.#numbers = new Float64Array(buffer, at, count * 3);
  }
  baseRev(i: number): number { return this.#numbers[i * 3 + 0]!; }
  rev(i: number): number { return this.#numbers[i * 3 + 1]!; }
  status(i: number): number { return this.#words[i * 6 + 4]!; }
  reserved(i: number): number { return this.#words[i * 6 + 5]!; }
}

/** 16-word rows, read in place (lith::sab rows section). */
export class MutationsSection {
  readonly length: number;
  readonly #words: Uint32Array;
  readonly #numbers: Float64Array;
  constructor(buffer: ArrayBufferLike, at: number, count: number) {
    this.length = count;
    this.#words = new Uint32Array(buffer, at, count * 16);
    this.#numbers = new Float64Array(buffer, at, count * 8);
  }
  leaf(i: number): number { return this.#numbers[i * 8 + 0]!; }
  rev(i: number): number { return this.#numbers[i * 8 + 1]!; }
  seq(i: number): number { return this.#words[i * 16 + 4]!; }
  start(i: number): number { return this.#words[i * 16 + 5]!; }
  end(i: number): number { return this.#words[i * 16 + 6]!; }
  text(i: number): number { return this.#words[i * 16 + 7]!; }
  composition(i: number): number { return this.#words[i * 16 + 8]!; }
  origin(i: number): number { return this.#words[i * 16 + 9]!; }
  inputType(i: number): number { return this.#words[i * 16 + 10]!; }
  anchor(i: number): number { return this.#words[i * 16 + 11]!; }
  focus(i: number): number { return this.#words[i * 16 + 12]!; }
  markedStart(i: number): number { return this.#words[i * 16 + 13]!; }
  markedEnd(i: number): number { return this.#words[i * 16 + 14]!; }
  reserved(i: number): number { return this.#words[i * 16 + 15]!; }
}

/** 12-word rows, read in place (lith::sab rows section). */
export class IntentsSection {
  readonly length: number;
  readonly #words: Uint32Array;
  readonly #numbers: Float64Array;
  constructor(buffer: ArrayBufferLike, at: number, count: number) {
    this.length = count;
    this.#words = new Uint32Array(buffer, at, count * 12);
    this.#numbers = new Float64Array(buffer, at, count * 6);
  }
  anchor(i: number): number { return this.#numbers[i * 6 + 0]!; }
  head(i: number): number { return this.#numbers[i * 6 + 1]!; }
  start(i: number): number { return this.#words[i * 12 + 4]!; }
  end(i: number): number { return this.#words[i * 12 + 5]!; }
  seq(i: number): number { return this.#words[i * 12 + 6]!; }
  kind(i: number): number { return this.#words[i * 12 + 7]!; }
  name(i: number): number { return this.#words[i * 12 + 8]!; }
  data(i: number): number { return this.#words[i * 12 + 9]!; }
  mods(i: number): number { return this.#words[i * 12 + 10]!; }
  items(i: number): number { return this.#words[i * 12 + 11]!; }
}

/** 2-word rows, read in place (lith::sab rows section). */
export class TransfersSection {
  readonly length: number;
  readonly #words: Uint32Array;
  constructor(buffer: ArrayBufferLike, at: number, count: number) {
    this.length = count;
    this.#words = new Uint32Array(buffer, at, count * 2);
  }
  mime(i: number): number { return this.#words[i * 2 + 0]!; }
  data(i: number): number { return this.#words[i * 2 + 1]!; }
}

const EDIT_EVENTS_SECTIONS: readonly SabSectionSpec[] = [
  { name: "batches", stride: 64 },
  { name: "acknowledgments", stride: 24 },
  { name: "mutations", stride: 64 },
  { name: "intents", stride: 48 },
  { name: "transfers", stride: 8 },
  { name: "strings", stride: 0 },
  { name: "results", stride: 8 },
];

/** One validated EditEvents packet, read in place. Throws a RangeError on a wrong magic, version or directory. */
export class EditEventsReader {
  readonly batches: BatchesSection;
  readonly acknowledgments: AcknowledgmentsSection;
  readonly mutations: MutationsSection;
  readonly intents: IntentsSection;
  readonly transfers: TransfersSection;
  readonly strings: BytePool;
  readonly results: Float64Array;
  constructor(buffer: ArrayBufferLike, base: number = 64) {
    const packet = openSabPacket(buffer, base, "EditEvents", EDIT_EVENTS_MAGIC, EDIT_EVENTS_VERSION, EDIT_EVENTS_SECTIONS);
    this.batches = new BatchesSection(buffer, packet.rowsAt(0), packet.rowsCount(0));
    this.acknowledgments = new AcknowledgmentsSection(buffer, packet.rowsAt(1), packet.rowsCount(1));
    this.mutations = new MutationsSection(buffer, packet.rowsAt(2), packet.rowsCount(2));
    this.intents = new IntentsSection(buffer, packet.rowsAt(3), packet.rowsCount(3));
    this.transfers = new TransfersSection(buffer, packet.rowsAt(4), packet.rowsCount(4));
    this.strings = packet.pool(5);
    this.results = packet.fixedF64(6);
  }
}
