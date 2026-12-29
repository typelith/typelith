// Typelith standard library: the part of ECMAScript lib 'es2020.bigint' that Typelith supports (adapted from TypeScript's lib.es2020.bigint.d.ts, Copyright (c) Microsoft Corporation, Apache-2.0: licenses/typescript.txt).
// Only the API the subset supports; the implementations are in packages/std/src/values/bigint.ts (bound by the naming convention of the
// front end). There is no BigInt64Array and no BigUint64Array.
//
// Every lib file is in every program (the runtime needs them all); a user's 'lib' only decides what user code may see
// (TSS0005).

/// <reference no-default-lib="true"/>

interface BigInt {
  /**
   * Returns a string representation of an object.
   * @param radix Specifies a radix for converting numeric values to strings.
   */
  toString(radix?: number): string;

  /** Returns the primitive value of the specified object. */
  valueOf(): bigint;
}

interface BigIntConstructor {
  (value: bigint | boolean | number | string): bigint;

  /**
   * Interprets the low bits of a BigInt as a 2's-complement signed integer.
   * All higher bits are discarded.
   * @param bits The number of low bits to use
   * @param int The BigInt whose bits to extract
   */
  asIntN(bits: number, int: bigint): bigint;
  /**
   * Interprets the low bits of a BigInt as an unsigned integer.
   * All higher bits are discarded.
   * @param bits The number of low bits to use
   * @param int The BigInt whose bits to extract
   */
  asUintN(bits: number, int: bigint): bigint;
}

declare var BigInt: BigIntConstructor;
