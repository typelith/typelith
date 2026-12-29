/** The 128-bit lower-case form of a Bluetooth UUID; 16- and 32-bit ones ("180d") are short for one under the Bluetooth base UUID. */
export function uuid(s: string): string {
  const lower = s.toLowerCase();
  return /^[0-9a-f]{4}([0-9a-f]{4})?$/.test(lower) ? lower.padStart(8, "0") + "-0000-1000-8000-00805f9b34fb" : lower;
}
