// AUTO-GENERATED from tools/wire/sab-schemas.ts (UiEvents, lith::sab). DO NOT EDIT.
// Regenerate: node tools/gen.mjs --only sab

import { HANDLE_HIGH_MULT, openSabPacket, type SabSectionSpec } from "../../sab-wire.gen.js";

export const UI_EVENTS_MAGIC = 0x5456454c;
export const UI_EVENTS_VERSION = 0x0001a529;
export const UI_EVENTS_HEADER_BYTES = 48;
export const UI_EVENTS_EVENTS_ROW_BYTES = 72;

/** 18-word rows, read in place (lith::sab rows section). */
export class EventsSection {
  readonly length: number;
  readonly #words: Uint32Array;
  readonly #numbers: Float64Array;
  readonly #singles: Float32Array;
  constructor(buffer: ArrayBufferLike, at: number, count: number) {
    this.length = count;
    this.#words = new Uint32Array(buffer, at, count * 18);
    this.#numbers = new Float64Array(buffer, at, count * 9);
    this.#singles = new Float32Array(buffer, at, count * 18);
  }
  a(i: number): number { return this.#numbers[i * 9 + 0]!; }
  b(i: number): number { return this.#numbers[i * 9 + 1]!; }
  target(i: number): number { return this.#words[i * 18 + 4]! + HANDLE_HIGH_MULT * this.#words[i * 18 + 5]!; }
  ticket(i: number): number { return this.#words[i * 18 + 6]! + HANDLE_HIGH_MULT * this.#words[i * 18 + 7]!; }
  kind(i: number): number { return this.#words[i * 18 + 8]!; }
  frame(i: number): number { return this.#words[i * 18 + 9]!; }
  sequence(i: number): number { return this.#words[i * 18 + 10]!; }
  reserved(i: number): number { return this.#words[i * 18 + 11]!; }
  pressure(i: number): number { return this.#singles[i * 18 + 12]!; }
  radius(i: number): number { return this.#singles[i * 18 + 13]!; }
  buttons(i: number): number { return this.#words[i * 18 + 14]!; }
  modifiers(i: number): number { return this.#words[i * 18 + 15]!; }
  pointer(i: number): number { return this.#words[i * 18 + 16]!; }
  device(i: number): number { return this.#words[i * 18 + 17]!; }
}

const UI_EVENTS_SECTIONS: readonly SabSectionSpec[] = [
  { name: "events", stride: 72 },
];

/** One validated UiEvents packet, read in place. Throws a RangeError on a wrong magic, version or directory. */
export class UiEventsReader {
  readonly flags: number;
  readonly events: EventsSection;
  constructor(buffer: ArrayBufferLike, base: number = 64) {
    const packet = openSabPacket(buffer, base, "UiEvents", UI_EVENTS_MAGIC, UI_EVENTS_VERSION, UI_EVENTS_SECTIONS);
    this.flags = packet.headerWord(0);
    this.events = new EventsSection(buffer, packet.rowsAt(0), packet.rowsCount(0));
  }
}

/** lith::sab flags `UiEventFlags` (tools/wire/sab-schemas.ts). */
export const UiEventFlags = {
  HasEditEvents: 0x1,
} as const;
export type UiEventFlags = (typeof UiEventFlags)[keyof typeof UiEventFlags];
