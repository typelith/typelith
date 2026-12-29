function greet(name: string, greeting: string = "hi", times = 1): string {
  let out = "";
  for (let i = 0; i < times; i++) out += greeting + " " + name + ";";
  return out;
}
const scale = (x: number, k = 10): number => x * k;
console.log(greet("bob"), greet("al", "yo", 2), scale(2), scale(2, 3));
