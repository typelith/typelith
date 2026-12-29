function observe(input: string): void {
  const n = +input;
  console.log(n, Object.is(n, -0));
}
for (const s of [" \t", "0x20", "+Infinity", "", "17x", "-0.0"]) observe(s);
