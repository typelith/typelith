function sw(k: number): string {
  let out = '';
  outer: for (let i = 0; i < 6; i++) {
    switch ((k + i) % 4) {
      case 0: out += 'a';
      case 1: out += 'b'; break;
      case 2: continue outer;
      default: out += 'd'; if (out.length > 7) break outer;
    }
    out += '.';
  }
  let j = 0;
  do { j += 2; } while (j < 5);
  return out + j;
}
console.log(sw(0), sw(1), sw(3));
export {};
