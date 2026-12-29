// With one common delay, submission order is also non-decreasing deadline order.
const count = 20000;
let fired = 0;
let ordered = true;
function arm(index: number): void {
  setTimeout(() => {
    if (index !== fired) ordered = false;
    fired++;
    if (fired === count) console.log(fired, "deadlines non-decreasing", ordered);
  }, 1);
}
for (let i = 0; i < count; i++) arm(i);
