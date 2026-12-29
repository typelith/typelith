// An exception thrown from a constructor during top-level initialization.
class Config {
  readonly port: number;
  constructor(port: number) {
    if (port <= 0) throw new RangeError(`invalid port ${port}`);
    this.port = port;
  }
}
const good = new Config(8080);
console.log("good", good.port);
const bad = new Config(-1);
console.log("bad", bad.port);
