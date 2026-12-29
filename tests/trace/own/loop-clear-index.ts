// Keep the short timers in submission order, interspersed with long timers.
// Remove internal nodes in a different order, reusing each freed slot immediately.
const removed: number[] = [];
function arm(index: number): void {
  setTimeout(() => console.log("survivor", index), 1);
  removed.push(setTimeout(() => console.log("cancelled", index), 100 + index % 7));
}
for (let i = 0; i < 24; i++) arm(i);
for (let i = 0; i < removed.length; i++) {
  clearTimeout(removed[(i * 7) % removed.length]);
  clearTimeout(setTimeout(() => console.log("replacement"), 0));
}
