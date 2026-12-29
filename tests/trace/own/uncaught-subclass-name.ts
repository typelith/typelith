// uncaught exceptions print by Error.prototype.toString: an Error subclass without name prints as "Error", one with name uses it.
class Plain extends Error {}
class Named extends Error {
  constructor(m: string) {
    super(m);
    this.name = "NamedError";
  }
}

try {
  throw new Plain("caught");
} catch (e) {
  console.log((e as Error).name, (e as Error).message);
}
console.log(new Named("x").name);
throw new Named("boom");
