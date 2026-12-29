import { targetFacts, type TargetFacts } from "./target.ts";

/** Unboxed ordinary numbers only. Value tags and explicit machine integers have separate codecs. */
export interface NumericSemantics {
  readonly precision: 24 | 53;
  readonly numberType: "float" | "double";
  readonly exactIntegerLimit: number;
  readonly supportsProvedIntNarrowing: boolean;
  materialize(this: void, value: number): number;
  caseKey(this: void, value: number): number | undefined;
  exactInteger(this: void, value: number): boolean;
}

function semantics({ precision }: TargetFacts): NumericSemantics {
  const exactIntegerLimit = 2 ** precision;
  const materialize = precision === 24 ? (n: number) => Math.fround(n) : (n: number) => n;
  return {
    precision, exactIntegerLimit, materialize,
    numberType: precision === 24 ? "float" : "double",
    supportsProvedIntNarrowing: precision === 53,
    caseKey(value) {
      const n = materialize(value);
      return (n | 0) === n ? n | 0 : undefined;
    },
    exactInteger(value) {
      return Number.isInteger(value) && !Object.is(value, -0) && Math.abs(value) <= exactIntegerLimit;
    },
  };
}

const embedded = semantics(targetFacts(32));
const wide = semantics(targetFacts(64));

export function numericSemantics(target?: TargetFacts): NumericSemantics {
  if (target === undefined || (target.pointerWidth === 64 && target.precision === wide.precision)) return wide;
  if (target.pointerWidth === 32 && target.precision === embedded.precision) return embedded;
  throw new Error("inconsistent target number precision");
}
