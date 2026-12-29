// One sample per invocation. The board prints the returned static ASCII line.
function filtered(sample: number): number {
  let state = 0;
  for (let i = 0; i < 3; ++i) state = (state + sample) * 0.5;
  return state;
}

export function firmware(sample: number): string {
  const x: number = 16777216, y: number = 16777217;
  if (!(x === y) || x < y) return "incorrect folding\n";
  if (sample + 1 === sample) return "precision limit\n";
  return filtered(sample) >= 21 ? "warm\n" : "cold\n";
}
