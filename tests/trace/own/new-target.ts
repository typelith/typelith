// `new.target` is refused with a message of its own.
class Shape {
  readonly name: string;
  constructor() { this.name = new.target.name; }
}
class Square extends Shape {}
console.log(new Square().name);
