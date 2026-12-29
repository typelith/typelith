// Constructor parameter properties and field initializers.
class Account {
  balance = 0;
  history: string[] = [];
  constructor(public readonly owner: string, private limit: number, protected tag: string = "std") {}
  deposit(n: number): void {
    this.balance += n;
    this.history.push(`+${n}`);
  }
  withdraw(n: number): boolean {
    if (n > this.balance + this.limit) return false;
    this.balance -= n;
    this.history.push(`-${n}`);
    return true;
  }
  describe(): string {
    return `${this.owner}[${this.tag}] ${this.balance} (${this.history.join(" ")})`;
  }
}
const a = new Account("ann", 50);
a.deposit(100);
console.log(a.withdraw(120), a.withdraw(100), a.balance);
console.log(a.describe());
const b = new Account("bob", 0, "gold");
b.deposit(5);
console.log(b.describe(), b.owner);
