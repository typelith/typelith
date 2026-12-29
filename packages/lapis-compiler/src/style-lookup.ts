/** One registry per native session. Only new rows cross the host boundary. */
export interface StyleLookup {
  resolve(classes: string, publish: (table: number[]) => void): number;
  inlineCalc(terms: number[]): number;
  attrVariants(): string[];
  /** the X values used by data-[state=X]: the k-th has value number k + 1 */
  stateValues(): string[];
  groupCount(): number;
  groupVariants(): number[];
  takeFont(): string;
  initialTable(): number[];
}
