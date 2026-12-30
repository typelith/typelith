import { tracked as field, cached, batched } from '@lapisui/core/signals';
class Counter {
  @field accessor n: number = 0;
  @cached get twice(): number { return this.n * 2; }
  @batched add(amount: number): number { this.n += amount; return this.twice; }
  @batched async later(): Promise<number> { this.n++; await Promise.resolve(); return this.n; }
}
