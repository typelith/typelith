export function equal<T>(actual: T, expected: T, message?: string): void {
  if (actual !== expected) throw new Error((message ?? '') + ' expected ' + String(expected) + ', got ' + String(actual));
}
export function notEqual<T>(actual: T, expected: T): void {
  if (actual === expected) throw new Error('unexpected equal values: ' + String(actual));
}
export function ok(value: boolean): void { if (!value) throw new Error('expected truthy condition'); }
export function deepEqual<T>(actual: readonly T[], expected: readonly T[]): void {
  equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) equal(actual[i], expected[i]);
}
