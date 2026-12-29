// Numeric and string enums.
enum Color {
  Red,
  Green,
  Blue = 10,
  Purple,
}
enum Dir {
  Up = "UP",
  Down = "DOWN",
}
console.log(Color.Red, Color.Green, Color.Blue, Color.Purple);
console.log(Dir.Up, Dir.Down);
function colorName(c: Color): string {
  switch (c) {
    case Color.Red:
      return "red";
    case Color.Green:
      return "green";
    case Color.Blue:
      return "blue";
    default:
      return "other";
  }
}
const cs: Color[] = [Color.Blue, Color.Red, Color.Purple, Color.Green];
console.log(cs.map(colorName).join(" "));
let d = Dir.Up;
if (d === Dir.Up) d = Dir.Down;
console.log(d, d === Dir.Down);
console.log(Color.Purple - Color.Blue, Color.Green + 1 === 2);
