export const counter = { n: 0 };
export function bump(): number {
  counter.n += 1;
  return counter.n;
}
