// #private fields and methods, private/protected modifiers.
class Vault {
  #secret: number;
  #log: string[] = [];
  private attempts = 0;
  constructor(secret: number) {
    this.#secret = secret;
  }
  #record(s: string): void {
    this.#log.push(s);
  }
  open(guess: number): boolean {
    this.attempts++;
    const ok = guess === this.#secret;
    this.#record(ok ? "ok" : "fail");
    return ok;
  }
  summary(): string {
    return `${this.attempts} attempts: ${this.#log.join(",")}`;
  }
  sameSecret(o: Vault): boolean {
    return this.#secret === o.#secret;
  }
}
const v = new Vault(42);
console.log(v.open(1), v.open(42), v.open(7));
console.log(v.summary());
console.log(v.sameSecret(new Vault(42)), v.sameSecret(new Vault(1)));
