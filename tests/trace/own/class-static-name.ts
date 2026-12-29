// A static field a class declares is its own key even under the names every function has.
class Named {
  static id = 1;
  static name = "x";
  static length = 2;
}
class Bare {}
console.log(JSON.stringify(Object.keys(Named)), Named.name, Named.length);
console.log(JSON.stringify(Object.entries(Named)), JSON.stringify(Object.keys(Bare)), Bare.name);
