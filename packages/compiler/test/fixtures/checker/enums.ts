enum Color {
  Red,
  Green = 5,
  Blue,
}
const enum Dir {
  Up = "UP",
  Down = "DOWN",
}
function name(c: Color): string {
  switch (c) {
    case Color.Red:
      return "red";
    case Color.Green:
      return "green";
  }
  return "other";
}
function flip(d: Dir): Dir {
  return d === Dir.Up ? Dir.Down : Dir["Up"];
}
function shade(): number {
  enum Level {
    Low = 1,
    High = 2,
  }
  return Level.High * 10;
}
console.log(name(Color.Blue), name(Color.Green), Color.Blue, flip(Dir.Up), shade());
