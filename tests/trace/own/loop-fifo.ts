function arm(i: number): void {
  setTimeout(() => console.log(i), 1);
}
for (let i = 0; i < 8; i++) arm(i);
