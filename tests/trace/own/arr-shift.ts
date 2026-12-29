// shift / unshift.
const q = [1, 2, 3];
console.log(q.shift(), q.join(","), q.length);
console.log(q.unshift(0), q.join(","));
console.log(q.unshift(-2, -1), q.join(","));
const e: number[] = [];
console.log(e.shift(), e.length);
const queue: string[] = ["a"];
let order = "";
let n = 0;
while (queue.length > 0 && n < 10) {
  const x = queue.shift()!;
  order += x;
  n++;
  if (x.length < 3) {
    queue.push(x + "L");
    queue.push(x + "R");
  }
}
console.log(order);
