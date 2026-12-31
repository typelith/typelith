// `new.target` is the class that was called with `new`, and undefined in anything that was called.
class Shape {
  readonly made: string;
  constructor(label: string = new.target.name) {
    if (new.target === Shape) throw new TypeError("Shape is abstract");
    const later = (): string => new.target.name;
    this.made = `${label} ${later()} ${new.target === Square} ${typeof new.target}`;
  }
}
class Square extends Shape {
  constructor() {
    const early = new.target.name;
    super();
    console.log(early, new.target.name);
  }
}
class Cube extends Square {}
function called(): unknown { return new.target; }
const arrow = (): unknown => called();
for (const s of [new Square(), new Cube()]) console.log(s.made);
console.log(called(), arrow());
try { new Shape(); } catch (e) { console.log(e instanceof TypeError ? e.message : "?"); }
class Failure extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}
class Missing extends Failure {}
console.log(new Missing("gone").name);
