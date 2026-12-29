// A bank simulation with classes, inheritance, errors and a transaction log.
class InsufficientFunds extends Error {
  constructor(public account: string, public needed: number) {
    super(`insufficient funds in ${account}: need ${needed.toFixed(2)}`);
    this.name = "InsufficientFunds";
  }
}
class Frozen extends Error {
  constructor(account: string) {
    super(`account ${account} is frozen`);
    this.name = "Frozen";
  }
}
type TxKind = "deposit" | "withdraw" | "transfer-in" | "transfer-out" | "interest" | "fee";
interface Tx {
  kind: TxKind;
  amount: number;
  balance: number;
}
abstract class Account {
  protected balance = 0;
  frozen = false;
  readonly log: Tx[] = [];
  constructor(readonly id: string, readonly owner: string) {}
  abstract monthly(): void;
  protected record(kind: TxKind, amount: number): void {
    this.log.push({ kind, amount, balance: this.balance });
  }
  available(): number {
    return this.balance;
  }
  getBalance(): number {
    return this.balance;
  }
  deposit(n: number, kind: TxKind = "deposit"): void {
    if (this.frozen) throw new Frozen(this.id);
    if (n <= 0) throw new RangeError("deposit must be positive");
    this.balance += n;
    this.record(kind, n);
  }
  withdraw(n: number, kind: TxKind = "withdraw"): void {
    if (this.frozen) throw new Frozen(this.id);
    if (n > this.available()) throw new InsufficientFunds(this.id, n - this.available());
    this.balance -= n;
    this.record(kind, n);
  }
  summary(): string {
    return `${this.id} (${this.owner}): ${this.balance.toFixed(2)} [${this.log.length} tx]`;
  }
}
class Checking extends Account {
  constructor(id: string, owner: string, private overdraft: number) {
    super(id, owner);
  }
  override available(): number {
    return this.balance + this.overdraft;
  }
  monthly(): void {
    if (this.balance < 0) {
      const fee = 5;
      this.balance -= fee;
      this.record("fee", fee);
    }
  }
}
class Savings extends Account {
  constructor(id: string, owner: string, private rate: number) {
    super(id, owner);
  }
  monthly(): void {
    const interest = Math.round(this.balance * this.rate * 100) / 100;
    if (interest > 0) {
      this.balance += interest;
      this.record("interest", interest);
    }
  }
}
class Bank {
  private accounts = new Map<string, Account>();
  private failures = 0;
  open(a: Account): void {
    this.accounts.set(a.id, a);
  }
  get(id: string): Account {
    const a = this.accounts.get(id);
    if (a === undefined) throw new Error(`no account ${id}`);
    return a;
  }
  transfer(from: string, to: string, n: number): boolean {
    try {
      const src = this.get(from);
      const dst = this.get(to);
      src.withdraw(n, "transfer-out");
      try {
        dst.deposit(n, "transfer-in");
      } catch (e) {
        src.deposit(n, "deposit");
        throw e;
      }
      return true;
    } catch (e) {
      this.failures++;
      console.log(`transfer ${from}->${to} ${n} failed: ${e instanceof Error ? `${e.name}: ${e.message}` : "?"}`);
      return false;
    }
  }
  endOfMonth(): void {
    this.accounts.forEach((a) => a.monthly());
  }
  report(): void {
    let total = 0;
    for (const a of this.accounts.values()) {
      console.log(a.summary());
      total += a.getBalance();
    }
    console.log(`total ${total.toFixed(2)}, failures ${this.failures}`);
  }
}
const bank = new Bank();
bank.open(new Checking("C1", "ann", 100));
bank.open(new Savings("S1", "ann", 0.01));
bank.open(new Checking("C2", "bob", 0));
bank.get("C1").deposit(500);
bank.get("C2").deposit(50);
bank.transfer("C1", "S1", 300);
bank.transfer("C2", "C1", 80);
bank.transfer("C1", "C2", 250);
bank.transfer("C1", "C2", 100);
bank.transfer("C1", "X9", 1);
bank.get("S1").frozen = true;
bank.transfer("C2", "S1", 10);
bank.get("S1").frozen = false;
for (let m = 0; m < 3; m++) bank.endOfMonth();
bank.report();
for (const tx of bank.get("C1").log) console.log(tx.kind, tx.amount, tx.balance);
try {
  bank.get("C2").deposit(-5);
} catch (e) {
  console.log(e instanceof RangeError, e instanceof Error ? e.message : "");
}
