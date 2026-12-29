class Source {
  private value = 7;
  protected label = "old";
  update(): void { this.value = 8; this.label = "new"; }
  read(): string { return `${this.value}:${this.label}`; }
}
const target = new Source();
const source = new Source();
source.update();
Object.assign(target, source);
console.log(target.read());
