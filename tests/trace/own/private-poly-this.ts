class Peer {
  value = 1;
  private get count(): number { return this.value; }
  private set count(n: number) { this.value = n; }
  private read(): number { return this.count; }
  copy(other: this): number {
    other.count = 42;
    return other.read();
  }
}
const first = new Peer();
const second = new Peer();
console.log(first.copy(second), first.value, second.value);
