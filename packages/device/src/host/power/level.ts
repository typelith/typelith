/** The platform reports two capacities in the same unit. A missing reading has no fraction. */
export function levelOf(level: number, scale: number): number | null {
  if (level < 0 || scale <= 0) return null;
  return Math.min(1, level / scale);
}
